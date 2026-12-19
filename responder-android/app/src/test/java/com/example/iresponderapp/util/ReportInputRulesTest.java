package com.example.iresponderapp.util;

import org.junit.Test;
import java.util.*;
import static org.junit.Assert.*;

public class ReportInputRulesTest {
    private Map<String,Object> patient(){Map<String,Object> p=new HashMap<>();p.put("name","Patient One");return p;}
    @Test public void submissionNeedsNarrativeWithoutPreventingIncompleteDraftRepresentation(){
        assertNotNull(ReportInputRules.narrativeError("   "));assertNotNull(ReportInputRules.narrativeError("Short"));
        assertNotNull(ReportInputRules.narrativeError("\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0"));
        assertNull(ReportInputRules.narrativeError("Recorded actual scene findings and assistance provided."));
    }
    @Test public void nativeCountsAndQuantitiesDoNotOverflow(){
        for(String value:new String[]{"","0","2147483647"})assertTrue(ReportInputRules.validCount(value));
        for(String value:new String[]{"-1","1.5","2147483648","9007199254740992"})assertFalse(ReportInputRules.validCount(value));
        assertTrue(ReportInputRules.validDecimal("0.25"));assertFalse(ReportInputRules.validDecimal(String.join("",Collections.nCopies(400,"9"))));
    }
    @Test public void oldClassCodesNeverMatchThePromptAndUnknownTextIsNotGuessed(){
        List<String> choices=Arrays.asList("Select Class","Class A - Ordinary Combustibles","Class B - Flammable Liquids","Class C - Electrical Equipment","Class D - Metals","Class K - Cooking Oils");
        assertEquals(3,ReportInputRules.optionIndex(choices,"C",true));assertEquals(3,ReportInputRules.optionIndex(choices,"class c",true));
        assertEquals(5,ReportInputRules.optionIndex(choices,"K",true));assertEquals(-1,ReportInputRules.optionIndex(choices,"Class E",true));
        assertEquals(-1,ReportInputRules.optionIndex(Arrays.asList("Select Ownership","Residential - Private","Residential - Rental"),"Residential",false));
    }
    @Test public void namesAndPhonesUseTheSameRulesForSignupAndEditing(){
        assertTrue(ReportInputRules.validName("Bo"));assertFalse(ReportInputRules.validName("  "));
        for(String phone:new String[]{"09123456789","+63 912-345-6789","639123456789"}){assertTrue(ReportInputRules.validPhone(phone,true));assertEquals("09123456789",ReportInputRules.normalizePhone(phone));}
        assertFalse(ReportInputRules.validPhone("++++++++++",false));assertFalse(ReportInputRules.validPhone("09123",true));assertTrue(ReportInputRules.validPhone("",false));assertFalse(ReportInputRules.validPhone("",true));
    }
    @Test public void bandsDoNotOverlapAndNeverInventAnExactCount(){
        assertEquals("",ReportInputRules.countBand(""));assertEquals("None",ReportInputRules.countBand("0"));
        assertEquals("3-5",ReportInputRules.countBand("5"));assertEquals("6-9",ReportInputRules.countBand("6"));assertEquals("10+",ReportInputRules.countBand("10"));
        assertTrue(ReportInputRules.bandMatches("3-6","6"));assertTrue(ReportInputRules.bandMatches("6-10","10"));
        assertTrue(ReportInputRules.bandMatches("1-2",""));assertFalse(ReportInputRules.bandMatches("None","1"));
    }
    @Test public void timePickerUsesRecordedTimeIncludingMidnightAndOldAmPmFormats(){
        assertEquals(Integer.valueOf(0),MdrrmoFormValues.recordedTimeMinutes("00:00"));assertEquals(Integer.valueOf(555),MdrrmoFormValues.recordedTimeMinutes("09:15"));
        assertEquals(Integer.valueOf(1265),MdrrmoFormValues.recordedTimeMinutes("9:05 PM"));assertEquals(Integer.valueOf(0),MdrrmoFormValues.recordedTimeMinutes("12:00am"));assertNull(MdrrmoFormValues.recordedTimeMinutes("Unknown"));
    }
    @Test public void everyObservationIsCheckedNotOnlyTheFirst(){
        Map<String,Object> p=patient();Map<String,String> readings=new LinkedHashMap<>();readings.put("t1","98%");readings.put("t2","abc");p.put("spo2",readings);
        assertNotNull(ReportInputRules.patientError(p));readings.put("t2","Unobtainable");assertNull(ReportInputRules.patientError(p));
        readings.put("t3","101%");assertNotNull(ReportInputRules.patientError(p));
    }
    @Test public void clinicalExtremesAndUnknownsAreNotReplacedByNormalValues(){
        Map<String,Object> p=patient();p.put("bp",Collections.singletonMap("t1","70/40 mmHg"));p.put("pulse_rate",Collections.singletonMap("t1","0"));p.put("temp",Collections.singletonMap("t1","30 C"));p.put("age","0.5");p.put("sex","Unknown");
        assertNull(ReportInputRules.patientError(p));assertEquals("0.5",p.get("age"));
        p.put("age","9999");assertNotNull(ReportInputRules.patientError(p));
        assertNotNull(ReportInputRules.patientError(new HashMap<>()));
        assertNotNull(ReportInputRules.patientError(Collections.singletonMap("id","automatic-id")));
    }
    @Test public void gcsComponentRangesTotalsAndNotTestableAreKeptDistinct(){
        Map<String,Object> p=patient();p.put("gcs_eye","4");p.put("gcs_verbal","5");p.put("gcs_motor","6");p.put("gcs_total","15");assertNull(ReportInputRules.patientError(p));
        p.put("gcs_total","14");assertNotNull(ReportInputRules.patientError(p));p.put("gcs_eye","99");assertNotNull(ReportInputRules.patientError(p));
        p.put("gcs_eye","NT");p.put("gcs_total","");assertNull(ReportInputRules.patientError(p));p.put("gcs_total","15");assertNotNull(ReportInputRules.patientError(p));
    }
    @Test public void finalSubmissionRechecksEditedDataAndNativeJsonPatientReadings(){
        Map<String,Object> report=new HashMap<>();report.put("report_type","GENERAL");report.put("narrative","");assertNotNull(ReportInputRules.submissionError("redcross",report));
        report.put("narrative","Recorded scene findings and assistance provided.");assertNull(ReportInputRules.submissionError("redcross",report));
        report.clear();report.put("incidentLocation","Daet");report.put("natureOfCall","Emergency");report.put("emergencyType","Medical");report.put("narrative","Assisted patient");
        report.put("patients","[{\"name\":\"Patient\",\"spo2\":{\"t1\":\"98\",\"t2\":\"abc\"}}]");assertNotNull(ReportInputRules.submissionError("mdrrmo",report));
        report.put("patients","[]");assertNull(ReportInputRules.submissionError("mdrrmo",report));report.put("casualties_count","99999999999999999999");assertNotNull(ReportInputRules.submissionError("mdrrmo",report));
    }
    @Test public void newPatientDropdownsStartUnrecordedAndGcsAcceptsNotTestableText() throws Exception {
        java.io.File root=new java.io.File("src/main/res");if(!root.exists())root=new java.io.File("app/src/main/res");
        javax.xml.parsers.DocumentBuilderFactory factory=javax.xml.parsers.DocumentBuilderFactory.newInstance();
        org.w3c.dom.Document patient=factory.newDocumentBuilder().parse(new java.io.File(root,"layout/item_mdrrmo_patient_entry.xml"));
        org.w3c.dom.Document arrays=factory.newDocumentBuilder().parse(new java.io.File(root,"values/arrays.xml"));
        org.w3c.dom.NodeList spinners=patient.getElementsByTagName("Spinner");assertTrue(spinners.getLength()>0);
        for(int i=0;i<spinners.getLength();i++) {
            String name=((org.w3c.dom.Element)spinners.item(i)).getAttribute("android:entries").replace("@array/","");boolean found=false;
            org.w3c.dom.NodeList choices=arrays.getElementsByTagName("string-array");
            for(int j=0;j<choices.getLength();j++){org.w3c.dom.Element choice=(org.w3c.dom.Element)choices.item(j);if(name.equals(choice.getAttribute("name"))){assertEquals("",MdrrmoFormValues.selectedValue(choice.getElementsByTagName("item").item(0).getTextContent()));found=true;}}
            assertTrue(name,found);
        }
        org.w3c.dom.NodeList inputs=patient.getElementsByTagName("EditText");int checked=0;
        for(int i=0;i<inputs.getLength();i++){org.w3c.dom.Element input=(org.w3c.dom.Element)inputs.item(i);if(input.getAttribute("android:id").startsWith("@+id/editGcs")){assertTrue(input.getAttribute("android:inputType").startsWith("text"));checked++;}}
        assertEquals(4,checked);
    }
}
