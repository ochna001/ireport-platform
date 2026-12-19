package com.example.iresponderapp.util;
import org.junit.Test;
import static org.junit.Assert.*;
public class IncidentTimeFormatterTest {
 @Test public void respectsOffsetsInsteadOfTreatingUtcAsDeviceTime() throws Exception {
  assertEquals(IncidentTimeFormatter.parse("2026-10-02T03:13:00Z"),IncidentTimeFormatter.parse("2026-10-02T11:13:00+08:00"));
  assertEquals(IncidentTimeFormatter.parse("2026-10-02T03:13:00Z"),IncidentTimeFormatter.parse("2026-10-01T23:13:00-04:00"));
 }
 @Test public void acceptsDatabaseMicrosecondsAndLegacyUtcValues() throws Exception {
  assertEquals(IncidentTimeFormatter.parse("2026-10-02T03:13:00.123Z"),IncidentTimeFormatter.parse("2026-10-02T03:13:00.123456+00:00"));
  assertEquals(IncidentTimeFormatter.parse("2026-10-02T03:13:00Z"),IncidentTimeFormatter.parse("2026-10-02T03:13:00"));
 }
 @Test(expected=java.text.ParseException.class) public void rejectsInvalidInsteadOfInventingATime() throws Exception {IncidentTimeFormatter.parse("not recorded");}
}
