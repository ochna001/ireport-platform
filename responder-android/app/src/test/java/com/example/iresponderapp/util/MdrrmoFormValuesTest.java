package com.example.iresponderapp.util;

import org.junit.Test;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;
import javax.xml.parsers.DocumentBuilderFactory;
import java.io.File;
import static org.junit.Assert.*;

public class MdrrmoFormValuesTest {
    @Test public void draftRoutingRecognizesCurrentAndLegacyDisasterForms() {
        assertTrue(MdrrmoFormValues.isDisasterReport("DISASTER", false));
        assertTrue(MdrrmoFormValues.isDisasterReport(" disaster ", false));
        assertTrue(MdrrmoFormValues.isDisasterReport("", true));
        assertFalse(MdrrmoFormValues.isDisasterReport("", false));
        assertFalse(MdrrmoFormValues.isDisasterReport("MEDICAL", true));
    }
    @Test public void validFirstChoicesAreRealValuesNotMissingSelections() {
        for(String value:new String[]{"Emergency","Medical","Residential","Hospital","Non-Emergency","Standby","Transfer"})
            assertEquals(value,MdrrmoFormValues.selectedValue(value));
        assertEquals("",MdrrmoFormValues.selectedValue("Select nature of call..."));
        assertEquals("",MdrrmoFormValues.selectedValue(null));
    }
    @Test public void actualFormArraysStartWithPromptsAndContainCrossAppChoices() throws Exception {
        File xml=new File("src/main/res/values/arrays.xml");if(!xml.exists())xml=new File("app/src/main/res/values/arrays.xml");
        NodeList arrays=DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(xml).getElementsByTagName("string-array");
        int checked=0;
        for(int i=0;i<arrays.getLength();i++) {
            Element array=(Element)arrays.item(i);String name=array.getAttribute("name");
            if(!name.matches("nature_of_call_options|emergency_type_options|area_type_options|facility_type_options"))continue;
            NodeList items=array.getElementsByTagName("item");assertEquals("",MdrrmoFormValues.selectedValue(items.item(0).getTextContent()));
            for(int j=1;j<items.getLength();j++)assertFalse(MdrrmoFormValues.selectedValue(items.item(j).getTextContent()).isEmpty());
            if(name.equals("emergency_type_options")){String all=array.getTextContent();assertTrue(all.contains("Rescue"));assertTrue(all.contains("Maritime Incident"));assertTrue(all.contains("Patient Transport"));}
            checked++;
        }
        assertEquals(4,checked);
    }
    @Test public void unknownCountsRemainDistinctFromConfirmedZero() {
        assertEquals("",MdrrmoFormValues.countText(null));assertEquals("",MdrrmoFormValues.countText("null"));
        assertEquals("0",MdrrmoFormValues.countText(0));assertEquals("7",MdrrmoFormValues.countText(" 7 "));
    }
    @Test public void countValidationRejectsNegativeFractionalAndOverflowWithoutRewritingThem() {
        for(String value:new String[]{"","0","3","2147483647"})assertTrue(value,MdrrmoFormValues.validOptionalCount(value));
        for(String value:new String[]{"-1","1.5","invalid","2147483648","999999999999999999999999"})assertFalse(value,MdrrmoFormValues.validOptionalCount(value));
        assertEquals("invalid",MdrrmoFormValues.countText("invalid"));
    }
    @Test public void unknownTimesAndExistingTimeFormatsDoNotForceInventedValues() {
        for(String time:new String[]{"","00:00","23:59","9:05","9:05 PM","12:00am"})assertTrue(time,MdrrmoFormValues.validOptionalTime(time));
        for(String time:new String[]{"24:00","12:60","0:05 PM","not a time"})assertFalse(time,MdrrmoFormValues.validOptionalTime(time));
    }
}
