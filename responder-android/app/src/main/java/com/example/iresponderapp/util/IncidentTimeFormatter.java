package com.example.iresponderapp.util;
import java.text.ParseException;
import java.text.ParsePosition;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
/** Parse server instants with their offsets, then let each view format locally. */
public final class IncidentTimeFormatter {
 private IncidentTimeFormatter() {}
 public static Date parse(String value) throws ParseException {
  if(value==null)throw new ParseException("Missing incident time",0);
  String text=value.trim();
  java.util.regex.Matcher fraction=java.util.regex.Pattern.compile("\\.(\\d+)(?=Z|[+-]|$)").matcher(text);
  if(fraction.find()){String ms=(fraction.group(1)+"000").substring(0,3);text=text.substring(0,fraction.start())+"."+ms+text.substring(fraction.end());}
  for(String pattern:new String[]{"yyyy-MM-dd'T'HH:mm:ss.SSSXXX","yyyy-MM-dd'T'HH:mm:ssXXX","yyyy-MM-dd'T'HH:mm:ss.SSS","yyyy-MM-dd'T'HH:mm:ss"}){
   SimpleDateFormat format=new SimpleDateFormat(pattern,Locale.US);format.setLenient(false);format.setTimeZone(TimeZone.getTimeZone("UTC"));
   ParsePosition at=new ParsePosition(0);Date parsed=format.parse(text,at);if(parsed!=null&&at.getIndex()==text.length())return parsed;
  }
  throw new ParseException("Invalid incident time",0);
 }
}
