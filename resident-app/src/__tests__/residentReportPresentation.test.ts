import {
  getResidentAgencyPresentation,
  getResidentIncidentTypeLabel,
  getResidentStatusPresentation,
  isResidentNotifiableStatus,
  isResidentTerminalStatus,
  matchesResidentReportFilter,
  getResidentReportJourney,
} from '../../lib/residentReportPresentation';

describe('resident report presentation', () => {
  it.each([
    ['road_crash', 'Possible road crash'],
    ['medical_emergency', 'Possible medical emergency'],
    ['emergency_transport', 'Possible emergency medical transport'],
    ['water_rescue', 'Possible person in distress in water'],
    ['drowning', 'Possible drowning or water distress'],
    ['maritime_incident', 'Possible boat or vessel emergency'],
    ['fire', 'Possible fire'],
    ['special_emergency', 'Other possible emergency'],
  ])('presents %s without technical codes or a confirmed diagnosis', (key, label) => {
    expect(getResidentIncidentTypeLabel(key)).toBe(label);
    expect(getResidentIncidentTypeLabel(key)).not.toContain('_');
  });
  it('does not call a normal image safe or a false report, and keeps unsupported keys neutral', () => {
    expect(getResidentIncidentTypeLabel('normal_or_non_emergency')).toBe('Incident report');
    expect(getResidentIncidentTypeLabel('new_contextual_type')).toBe('Incident report');
    expect(getResidentIncidentTypeLabel('unknown')).toBe('Incident report');
  });
  it.each(['rejected', 'cancelled', 'resolved', 'closed', ' REJECTED '])(
    'keeps terminal status %s in Completed and out of Active', (status) => {
      expect(isResidentTerminalStatus(status)).toBe(true);
      expect(matchesResidentReportFilter(status, 'active')).toBe(false);
      expect(matchesResidentReportFilter(status, 'completed')).toBe(true);
      expect(matchesResidentReportFilter(status, 'all')).toBe(true);
    },
  );

  it.each(['pending', 'ai_routing', 'assigned', 'responding', 'in_progress'])(
    'keeps ongoing status %s in Active', (status) => {
      expect(matchesResidentReportFilter(status, 'active')).toBe(true);
      expect(matchesResidentReportFilter(status, 'completed')).toBe(false);
    },
  );

  it('names rejection consistently and does not imply an upcoming assignment', () => {
    expect(getResidentStatusPresentation('rejected').label).toBe('Report not accepted');
    expect(getResidentAgencyPresentation('unknown', 'rejected').name).toBe('Not assigned');
    expect(getResidentAgencyPresentation('bfp', 'rejected').isAssigned).toBe(false);
    expect(getResidentReportJourney('rejected')).toEqual({ stages: ['submitted', 'rejected'], currentIndex: 1 });
  });

  it('ends cancelled and closed journeys with their actual outcome, without claiming resolution', () => {
    expect(getResidentReportJourney('cancelled')).toEqual({ stages: ['submitted', 'cancelled'], currentIndex: 1 });
    expect(getResidentReportJourney('closed')).toEqual({ stages: ['submitted', 'review', 'response', 'closed'], currentIndex: 3 });
    expect(getResidentReportJourney('pending').currentIndex).toBe(1);
    expect(getResidentReportJourney('responding').currentIndex).toBe(2);
    expect(getResidentReportJourney('resolved').currentIndex).toBe(3);
  });

  it('localizes status labels and explanations in Filipino', () => {
    const rejected = getResidentStatusPresentation('rejected', undefined, 'tl');
    expect(rejected.label).toBe('Hindi tinanggap ang report');
    expect(rejected.hint).toContain('Hindi tinanggap');
    expect(getResidentStatusPresentation('pending', undefined, 'tl').label).toBe('Natanggap ang report');
    expect(getResidentStatusPresentation('pending', { state: 'accepted', owner_station: { name: 'Fire desk' } }, 'tl').hint).toContain('Fire desk');
  });

  it.each(['ai_routing', 'pending'])('hides internal %s status behind Report received', (status) => {
    expect(getResidentStatusPresentation(status).label).toBe('Report received');
  });

  it('does not present a recommended agency as assigned during internal review', () => {
    expect(getResidentAgencyPresentation('bfp', 'ai_routing')).toEqual({
      label: 'Agency assignment',
      name: 'Pending',
      isAssigned: false,
    });
  });

  it('shows the agency after the report is assigned', () => {
    expect(getResidentAgencyPresentation('bfp', 'assigned').name).toBe('Bureau of Fire Protection');
    expect(getResidentStatusPresentation('assigned').label).toBe('Responder assigned');
  });

  it('distinguishes routed and accepted desks from field assignment', () => {
    expect(getResidentStatusPresentation('pending',{state:'awaiting_acceptance',target_station:{name:'Fire desk'}}).label).toBe('Awaiting desk acceptance');
    const accepted=getResidentStatusPresentation('pending',{state:'accepted',owner_station:{name:'Fire desk'}});
    expect(accepted.label).toBe('Desk reviewing report');
    expect(accepted.milestone).toBe('received');
    expect(getResidentStatusPresentation('pending',{state:'transfer_pending',owner_station:{name:'Fire desk'},target_station:{name:'Medical desk'}}).hint).toContain('Fire desk remains responsible');
  });

  it('does not notify residents for internal routing states', () => {
    expect(isResidentNotifiableStatus('pending')).toBe(false);
    expect(isResidentNotifiableStatus('ai_routing')).toBe(false);
    expect(isResidentNotifiableStatus('assigned')).toBe(true);
  });
});
