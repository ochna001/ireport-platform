package com.example.iresponderapp.util;

import java.util.*;
import java.util.regex.*;
import com.google.gson.Gson;

/** Format and consistency checks only. These do not infer clinical findings. */
public final class ReportInputRules {
    public static final long MAX_COUNT = Integer.MAX_VALUE;
    private ReportInputRules() {}
    public static String text(Object value) { return value == null ? "" : String.valueOf(value).replaceAll("^[\\s\\p{Zs}]+|[\\s\\p{Zs}]+$", ""); }
    public static boolean unknown(Object value) {
        return Arrays.asList("", "null", "unknown", "not recorded", "not assessed", "unobtainable", "unable to obtain", "not applicable", "n/a", "na", "nt", "not testable").contains(text(value).toLowerCase(Locale.US));
    }
    public static boolean validCount(String value) {
        String v=text(value); if(v.isEmpty())return true;
        if(!v.matches("[0-9]+"))return false;
        try{return Long.parseLong(v)<=MAX_COUNT;}catch(NumberFormatException e){return false;}
    }
    public static boolean validDecimal(String value) {
        String v=text(value);if(v.isEmpty())return true;
        if(!v.matches("[0-9]+(?:\\.[0-9]+)?"))return false;
        return Double.isFinite(Double.parseDouble(v));
    }
    public static String narrativeError(String value) {
        return text(value).length()<20 ? "Add an incident narrative of at least 20 characters before submitting." : null;
    }
    public static boolean validName(String value) { return text(value).length()>=2; }
    public static String normalizePhone(String input) {
        String v=text(input).replaceAll("[\\s()\\-]", "");
        if(v.matches("09[0-9]{9}"))return v;
        if(v.matches("\\+?639[0-9]{9}"))return "0"+v.replaceFirst("^\\+?63", "");
        return v;
    }
    public static boolean validPhone(String input,boolean required) {
        return !required&&text(input).isEmpty() || normalizePhone(input).matches("09[0-9]{9}");
    }
    public static String fireClass(String value) {
        Matcher m=Pattern.compile("^(?:class\\s+)?([ABCDK])(?:$|\\s*[-:]|\\s+)",Pattern.CASE_INSENSITIVE).matcher(text(value));
        return m.find()?m.group(1).toUpperCase(Locale.US):"";
    }
    public static int optionIndex(List<String> options,String value,boolean classField) {
        for(int i=0;i<options.size();i++)if(options.get(i).equalsIgnoreCase(text(value)))return i;
        String code=classField?fireClass(value):"";
        if(!code.isEmpty())for(int i=0;i<options.size();i++)if(code.equals(fireClass(options.get(i))))return i;
        return -1;
    }
    public static String countBand(String value) {
        if(text(value).isEmpty()||!validCount(value))return "";
        long n=Long.parseLong(value.trim());return n==0?"None":n<=2?"1-2":n<=5?"3-5":n<=9?"6-9":"10+";
    }
    public static boolean bandMatches(String band,String count) {
        if(text(band).isEmpty()||text(count).isEmpty())return true;
        if(!validCount(count))return false;
        long n=Long.parseLong(count.trim());String b=text(band);
        if(b.equalsIgnoreCase("None"))return n==0;
        Matcher range=Pattern.compile("^(\\d+)\\s*[-–]\\s*(\\d+)$").matcher(b);
        try {
            if(range.matches())return n>=Long.parseLong(range.group(1))&&n<=Long.parseLong(range.group(2));
            if(b.matches("\\d+\\+"))return n>=Long.parseLong(b.substring(0,b.length()-1));
        }catch(NumberFormatException ignored){}
        return false;
    }
    public static Double number(Object raw,String unit) {
        if(unknown(raw))return null;
        String v=text(raw).replaceFirst("(?i)\\s*(?:"+unit+")\\s*$", "").trim();
        if(!v.matches("[-+]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)"))return null;
        try{double n=Double.parseDouble(v);return Double.isFinite(n)?n:null;}catch(NumberFormatException e){return null;}
    }
    private static String measurement(String key,Object raw) {
        if(unknown(raw))return null;
        if(key.equals("bp")) {
            String value=text(raw).replaceFirst("(?i)\\s*mmHg$","");
            String[] pair=value.split("/",-1);
            if(pair.length==2&&number(pair[0],"mmHg")!=null&&number(pair[1],"mmHg")!=null&&number(pair[0],"mmHg")>=0&&number(pair[1],"mmHg")>=0)return null;
            return "Blood pressure: use systolic/diastolic, or record Unknown / Unobtainable.";
        }
        if(key.equals("obs_time"))return MdrrmoFormValues.validOptionalTime(text(raw))?null:"Observation time: use HH:mm or a recorded AM/PM time.";
        String unit=key.equals("spo2")?"%":key.equals("temp")?"°?C":key.equals("pulse_rate")?"bpm|/min":key.equals("resp_rate")?"/min|breaths/min":key.equals("cap_vital")?"s|sec|seconds":"";
        Double n=number(raw,unit);
        if(n==null)return key+": enter a number, or record Unknown / Not assessed.";
        if(!key.equals("temp")&&n<0)return key+": enter a non-negative number.";
        if(key.equals("spo2")&&n>100)return "SpO2 must be between 0 and 100 percent.";
        if(key.equals("pain")&&n>10)return "Pain score must be between 0 and 10.";
        return null;
    }
    public static String patientError(Map<String,?> p) {
        if(!meaningful(p))return "Remove the empty patient entry, or record the patient / assessment details.";
        if(!unknown(p.get("age"))){Double age=number(p.get("age"),"years?|yrs?");if(age==null||age<0||age>150)return "Age: enter years between 0 and 150, or leave unknown.";}
        String sex=text(p.get("sex")).toLowerCase(Locale.US);
        if(!unknown(sex)&&!Arrays.asList("m","f","male","female","other").contains(sex))return "Sex: use Male, Female, Other or Unknown.";
        for(String key:new String[]{"obs_time","bp","pulse_rate","resp_rate","temp","spo2","cap_vital","pain","glucose"}) {
            Object value=p.get(key);
            if(value instanceof Map)for(Object reading:((Map<?,?>)value).values()){String error=measurement(key,reading);if(error!=null)return error;}
            else {String error=measurement(key,value);if(error!=null)return error;}
        }
        String[] keys={"gcs_eye","gcs_verbal","gcs_motor","gcs_total"};int[] minimum={1,1,1,3},maximum={4,5,6,15};Double[] scores=new Double[4];
        for(int i=0;i<keys.length;i++)if(!unknown(p.get(keys[i]))){Double n=number(p.get(keys[i]),"");if(n==null||n!=Math.rint(n)||n<minimum[i]||n>maximum[i])return keys[i]+": use the score range shown on the form, or leave unknown.";scores[i]=n;}
        if(scores[0]!=null&&scores[1]!=null&&scores[2]!=null&&scores[3]!=null&&scores[3].doubleValue()!=scores[0]+scores[1]+scores[2])return "GCS total does not match the three component scores.";
        for(int i=0;i<3;i++)if(Arrays.asList("nt","not testable").contains(text(p.get(keys[i])).toLowerCase(Locale.US))&&scores[3]!=null)return "Leave GCS total unrecorded when a component is not testable.";
        return null;
    }
    private static boolean meaningful(Map<?,?> values) {
        for(Map.Entry<?,?> entry:values.entrySet())if(!"id".equals(entry.getKey())){Object value=entry.getValue();if(value instanceof Map?meaningful((Map<?,?>)value):!unknown(value))return true;}
        return false;
    }
    /** Recheck the final payload after asynchronous access checks/media uploads. Draft saves are exempt. */
    public static String submissionError(String agency,Map<String,?> details) {
        String template=agency.toLowerCase(Locale.US);
        if("GENERAL".equalsIgnoreCase(text(details.get("report_type"))))return narrativeError(text(details.get("narrative")));
        if(template.equals("pnp")){String error=narrativeError(text(details.get("narrative")));if(error!=null)return error;}
        if(template.equals("bfp")) {
            if(text(details.get("fireLocation")).isEmpty())return "Incident location is required.";
            String operation="";
            String rescueType="";
            Object statsObj=details.get("bfp_statistics");
            if(statsObj instanceof Map){
                operation=text(((Map<?,?>)statsObj).get("operation"));
                rescueType=text(((Map<?,?>)statsObj).get("rescueType"));
            }
            if("Technical rescue".equalsIgnoreCase(operation)){
                if(MdrrmoFormValues.selectedValue(rescueType).isEmpty())return "Select the technical rescue type before submitting.";
            } else if(!"Other emergency".equalsIgnoreCase(operation)) {
                if(MdrrmoFormValues.selectedValue(details.get("classOfFire")).isEmpty())return "Select the fire class before submitting.";
            }
        }
        for(String key:new String[]{"casualties_count","number_of_victims","victims_count","casualties_dead","casualties_injured","casualties_missing","families_affected","individuals_affected"}) {
            Object raw=details.get(key);boolean valid=raw instanceof Number?Double.isFinite(((Number)raw).doubleValue())&&((Number)raw).doubleValue()>=0&&((Number)raw).doubleValue()<=MAX_COUNT&&((Number)raw).doubleValue()==Math.rint(((Number)raw).doubleValue()):validCount(text(raw));
            if(!valid)return key+": enter a non-negative whole number within the supported range, or leave unknown.";
        }
        if(template.equals("mdrrmo")||template.equals("pdrrmo")) {
            boolean disaster="DISASTER".equalsIgnoreCase(text(details.get("report_type")))||details.containsKey("disaster_type");
            if(disaster){if(MdrrmoFormValues.selectedValue(details.get("disaster_type")).isEmpty()||text(details.get("affected_area")).isEmpty()||text(details.get("narrative")).isEmpty())return "Record the disaster type, affected area and narrative before submitting.";
                long componentSum=0; boolean hasComponent=false;
                for(String ck:new String[]{"casualties_dead","casualties_injured","casualties_missing"}){
                    String cv=text(details.get(ck));
                    if(!cv.isEmpty()&&validCount(cv)){componentSum+=Long.parseLong(cv);hasComponent=true;}
                }
                String exactCount=text(details.get("casualties_count"));
                if(!exactCount.isEmpty()&&validCount(exactCount)&&hasComponent&&Long.parseLong(exactCount)<componentSum){
                    return "Number of casualties ("+exactCount+") cannot be less than dead + injured + missing ("+componentSum+").";
                }
                String effectiveCount=!exactCount.isEmpty()?exactCount:(hasComponent?String.valueOf(componentSum):"");
                if(!bandMatches(text(details.get("casualties_category")),effectiveCount))return "The casualty range and exact count disagree.";
            }else {
                if(text(details.get("incidentLocation")).isEmpty()||text(details.get("narrative")).isEmpty()||MdrrmoFormValues.selectedValue(details.get("natureOfCall")).isEmpty()||MdrrmoFormValues.selectedValue(details.get("emergencyType")).isEmpty())return "Record the incident location, nature of call, response type and narrative before submitting.";
                for(String key:new String[]{"time_call","time_dispatch","time_scene","time_depart","time_facility","time_handover","time_clear","time_base"})if(!MdrrmoFormValues.validOptionalTime(text(details.get(key))))return key+": enter a valid time or leave unknown.";
                Object raw=details.get("patients");
                try {
                    if(raw instanceof String)raw=new Gson().fromJson((String)raw,Object.class);
                    if(raw!=null&&!(raw instanceof List))return "The patient list could not be read. Reopen the draft and check its patient entries.";
                    if(raw instanceof List)for(int i=0;i<((List<?>)raw).size();i++) {
                        Object patient=((List<?>)raw).get(i);if(!(patient instanceof Map))return "Check patient "+(i+1)+".";
                        @SuppressWarnings("unchecked") String error=patientError((Map<String,?>)patient);if(error!=null)return "Patient "+(i+1)+": "+error;
                    }
                }catch(Exception e){return "The patient list could not be read. Reopen the draft and check its patient entries.";}
            }
        }
        return null;
    }
}
