import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ResponseRequirementsPanel, { ResponseAssessmentSources } from '../../renderer/components/ResponseRequirementsPanel';
import type { ResponseRequirements } from '../../shared/responseRequirements';

afterEach(cleanup);
const assessment: ResponseRequirements = {
  rules_version: 'ak-response-1.0', input_snapshot_hash: 'abc', created_at: '2026-10-17T00:00:00Z',
  priority: 'immediate_review', assessment_state: 'provisional', requires_prompt_review: true,
  facts: [{ fact_id: 'rf-1', field: 'unresponsive', value: 'yes', source_id: 'resident-message:1',
    quote: 'The rider is unconscious.', subject: 'rider', extraction: 'explicit_phrase' }],
  matched_rules: [{ rule_id: 'AK-MED-01', explanation: 'A life-threatening warning sign is reported.',
    fact_ids: ['rf-1'], references: ['https://digital.nhs.uk/services/nhs-pathways/how-it-works'] }],
  capabilities: [{ capability: 'ems', rule_ids: ['AK-MED-01'], quantity: null }],
  missing_information: ['abnormal_breathing'], next_questions: ['Is the person breathing normally?'],
  verification_flags: [], advisory_only: true,
};

describe('response requirements', () => {
  it('surfaces provisional fire urgency, life safety questions, and fire intake guidance', () => {
    const trapped = 'Is anyone trapped or unable to get away?';
    const currentFire = 'Is the fire still burning at the reported location?';
    render(<ResponseRequirementsPanel assessment={{ ...assessment, priority: 'review_needed', facts: [], capabilities: [],
      matched_rules: [{ rule_id: 'AK-FIRE-04', explanation: 'Visible fire with a current request for help.', fact_ids: [], references: [] }],
      missing_information: ['entrapment', 'current_fire'], next_questions: [trapped, currentFire],
    }} evidence={{ likely_incident_type: 'fire', questions_to_improve_confidence: ['What is burning?', 'Is there a fire happening now?'] }} />);

    expect(screen.getByRole('heading', { name: 'P2 · Verify quickly' })).toBeVisible();
    expect(screen.getByText('P1 highest · P2 verify quickly · P3 routine')).toBeVisible();
    expect(screen.getByText(/Possible structure fire/)).toBeVisible();
    const questions = within(screen.getByRole('region', { name: 'Questions for the reporter' }));
    expect(questions.getAllByRole('listitem')[0]).toHaveTextContent(trapped);
    expect(questions.getAllByRole('listitem')[1]).toHaveTextContent(currentFire);
    expect(questions.queryByText('Is there a fire happening now?')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'BFP guidance on reporting a fire to 911' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mandaluyong fire intake checklist' })).not.toBeInTheDocument();
  });

  it.each([true, false])('keeps image-only observations out of resident answers (explicit provenance: %s)', explicit => {
    render(<ResponseRequirementsPanel assessment={{ ...assessment, priority: 'review_needed',
      facts: [{ ...assessment.facts[0], field: 'public_safety_threat', source_id: 'photo:media-0',
        subject: 'reported_scene', ...(explicit ? { provenance: 'candidate_observation' as const } : {}) }] }}
      residentDescription="Photo report with 1 photo and no written description."
      evidence={{ likely_incident_type: 'public_safety', photo_findings: [{ media_id: 'media-0', accepted: true,
        grounded_description: 'A woman throws a punch towards a man.' }],
        questions_to_improve_confidence: ['What is happening now, and is anyone in danger?'],
        verification_flags: [{ code: 'photo_has_limited_scene_context', message: 'Check the surrounding area.' }] }} />);
    const information = screen.getByRole('region', { name: 'Information available' });
    expect(within(information).queryByText('Reported by the resident')).not.toBeInTheDocument();
    expect(within(information).getByText('A woman throws a punch towards a man.')).toBeInTheDocument();
    expect(within(information).getByText('Ask whether anyone is in danger or needs help.')).toBeInTheDocument();
    expect(screen.getByText('What else is happening outside the area shown here?')).toBeInTheDocument();
    expect(screen.queryByText('What is happening outside the photo, and is anyone currently in danger?')).not.toBeInTheDocument();
  });
  it('presents a police review topic, reported safety concern, and response support without exposing codes', () => {
    render(<ResponseRequirementsPanel assessment={{ ...assessment, priority: 'review_needed',
      facts: [{ ...assessment.facts[0], field: 'public_safety_threat', subject: 'incident' }], capabilities: [{ capability: 'law_enforcement', rule_ids: [], quantity: null }] }}
      evidence={{ likely_incident_type: 'public_safety' }} />);
    expect(screen.getByLabelText('Incident to review')).toHaveTextContent('Possible crime or violence');
    expect(screen.getByText('Possible crime or conflict reported · Yes')).toBeInTheDocument();
    expect(screen.getByText('Police response')).toBeInTheDocument();
    expect(screen.queryByText(/public_safety|law_enforcement|confirmed crime|guilty/)).not.toBeInTheDocument();
  });
  it('explains BFP hazard support and photo concerns in plain language', () => {
    render(<ResponseRequirementsPanel assessment={{ ...assessment, priority: 'undetermined', facts: [],
      capabilities: [{ capability: 'utility_isolation', rule_ids: [], quantity: null }] }}
      evidence={{ likely_incident_type: 'chemical_spill', verification_flags: [{ code: 'description_may_conflict_with_photo', message: 'description_may_conflict_with_photo' }] }} />);
    expect(screen.getByLabelText('Incident to review')).toHaveTextContent('Possible hazardous substance incident');
    expect(screen.getByText('Electrical or utility hazard response')).toBeInTheDocument();
    expect(screen.getByText('The account and photo need checking')).toBeInTheDocument();
    expect(screen.queryByText(/chemical_spill|utility_isolation|description_may_conflict_with_photo/)).not.toBeInTheDocument();
  });
  it('shows the water-distress topic separately from response priority without claiming confirmed drowning', () => {
    render(<ResponseRequirementsPanel assessment={{ ...assessment, priority: 'undetermined', facts: [], capabilities: [] }}
      evidence={{ likely_incident_type: 'water_rescue' }} />);
    const topic = screen.getByLabelText('Incident to review');
    expect(topic).toHaveTextContent('Possible person in distress in water');
    expect(topic).toHaveTextContent('Confirm whether the person needs help now');
    expect(screen.getByRole('heading', { name: 'Needs details' })).toBeVisible();
    expect(screen.queryByText(/water_rescue|confirmed drowning/)).not.toBeInTheDocument();
  });
  it('presents a maritime video as attachment evidence rather than a photo or resident answer', () => {
    render(<ResponseRequirementsPanel assessment={{ ...assessment, priority: 'undetermined', facts: [],
      matched_rules: [], capabilities: [], next_questions: [] }}
      residentDescription="Video report with one short clip and no written description."
      evidence={{ likely_incident_type: 'maritime_incident', photo_findings: [{ media_id: 'media-0', accepted: true,
        grounded_description: 'A thermal video shows an overturned vessel and a raft in open water. No distinct human figures are visible.' }],
        questions_to_improve_confidence: ['Is the boat still in danger, and is anyone on board or in the water?',
          'What is happening outside this tight view? Share a wider view only if safe.'],
        verification_flags: [{ code: 'photo_has_limited_scene_context', message: 'Check the surrounding area.' }] }} />);
    const information = screen.getByRole('region', { name: 'Information available' });
    expect(within(information).getByText('Video report only. No written account of what happened.')).toBeInTheDocument();
    expect(within(information).getByText('What the attachments suggest')).toBeInTheDocument();
    expect(within(information).getByText('Attachment 1:')).toBeInTheDocument();
    expect(within(information).getByText(/A thermal video shows an overturned vessel/)).toBeInTheDocument();
    expect(screen.getByText('The attachment does not show the whole scene')).toBeInTheDocument();
    expect(screen.queryByText(/^Photo 1/)).not.toBeInTheDocument();
    expect(screen.queryByText('What the photos suggest')).not.toBeInTheDocument();
    expect(within(information).queryByText('Reported by the resident')).not.toBeInTheDocument();
    const questions = screen.getByRole('region', { name: 'Questions for the reporter' });
    expect(within(questions).getByText('Is the boat still in danger, and is anyone on board or in the water?')).toBeInTheDocument();
    expect(within(questions).getByText('What is happening outside this tight view? Share a wider view only if safe.')).toBeInTheDocument();
    expect(within(questions).queryByText('What else is happening outside the area shown here?')).not.toBeInTheDocument();
  });
  it('asks what happened for an ordinary photo and lets the dispatcher prepare that question', () => {
    const prepare=vi.fn();
    render(<ResponseRequirementsPanel assessment={{...assessment,priority:'undetermined',facts:[],next_questions:['Is anyone injured or experiencing pain?']}}
      evidence={{likely_incident_type:'normal_or_non_emergency',questions_to_improve_confidence:['Is anyone injured or experiencing pain?']}}
      residentDescription="Photo report with 1 photo and no written description." onAskQuestion={prepare} />);
    const region=screen.getByRole('region',{name:'Questions for the reporter'});
    expect(within(region).getByText('What happened, and what help do you need?')).toBeInTheDocument();
    expect(within(region).queryByText('Is anyone injured or experiencing pain?')).not.toBeInTheDocument();
    fireEvent.click(within(region).getByRole('button',{name:'Prepare question: What happened, and what help do you need?'}));
    expect(prepare).toHaveBeenCalledWith('What happened, and what help do you need?');
  });
  it('presents classifier-only photo findings as plain observations and prompts a current-situation check', () => {
    render(<ResponseRequirementsPanel evidence={{photo_findings:[{media_id:'photo-1',accepted:true,incident_signals:[['normal_or_non_emergency',0.93]]}]}} />);
    expect(screen.getByText('No clear emergency visible in this photo.')).toBeInTheDocument();
    expect(screen.getByText(/Ask what is happening now/)).toBeInTheDocument();
    expect(screen.queryByText(/normal_or_non_emergency|Image classifier suggests|Classifier labels/)).not.toBeInTheDocument();
  });
  it('shows prompt review, medical capability, and human quantity decision with sourced evidence', () => {
    render(<ResponseRequirementsPanel assessment={assessment} />);
    expect(screen.getByRole('heading', { name: 'P1 · Review now' })).toBeVisible();
    expect(screen.getByText('Medical response')).toBeInTheDocument();
    expect(screen.getByText('Review dispatch while you verify the details.')).toBeInTheDocument();
    render(<ResponseAssessmentSources assessment={assessment} />);
    const sources = screen.getByRole('region', { name: 'How priority was assessed' });
    expect(within(sources).getByText(/The rider is unconscious/)).toBeVisible();
    expect(within(sources).getByText('A life-threatening warning sign is reported.')).toBeVisible();
    expect(within(sources).queryByText(/AK-MED-01|Input snapshot|Technical details|rf-1/)).not.toBeInTheDocument();
  });
  it('keeps unknown priority visible without making a low urgency claim', () => {
    render(<ResponseRequirementsPanel assessment={{ ...assessment, priority: 'undetermined', capabilities: [] }} />);
    expect(screen.getByRole('heading', { name: 'Needs details' })).toBeVisible();
    expect(screen.getByText('Details to check')).toBeVisible();
    expect(screen.getByText('Abnormal breathing')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Response support' })).not.toBeInTheDocument();
    expect(screen.queryByText('Low')).not.toBeInTheDocument();
  });

  it('keeps immediate safety questions first, deduplicates them, and prepares rather than sends', () => {
    const prepare = vi.fn();
    render(<ResponseRequirementsPanel assessment={assessment} evidence={{
      questions_to_improve_confidence: ['Is the person breathing normally?', 'When was this photo taken?'],
      verification_flags: [{ code: 'night_photo_during_day', message: 'Verification suggested: timing mismatch' }],
    }} onAskQuestion={prepare} />);
    const questions = screen.getByRole('region', { name: 'Questions for the reporter' });
    expect(within(questions).getAllByRole('listitem')[0]).toHaveTextContent('Is the person breathing normally?');
    expect(within(questions).getAllByText('Is the person breathing normally?')).toHaveLength(1);
    fireEvent.click(within(questions).getByRole('button', { name: 'Prepare question: When was this photo taken?' }));
    expect(prepare).toHaveBeenCalledWith('When was this photo taken?');
    expect(screen.getByText('Photo timing needs checking')).toBeInTheDocument();
    expect(screen.queryByText('night_photo_during_day')).not.toBeInTheDocument();
  });

  it('distinguishes a photo-only report from resident answers and keeps technical text out of the summary', () => {
    render(<ResponseRequirementsPanel assessment={{...assessment, facts: [], priority: 'undetermined'}} residentDescription="Photo report with 1 photo and no written description." evidence={{accepted: false, photo_findings: [{media_id: 'media-0', accepted: true, headline: 'verification_limited_scene: Flames are visible; the surrounding area is not shown.'}]}} />);
    expect(screen.getByText('Photo report only. No written account of what happened.')).toBeInTheDocument();
    expect(screen.getByText('Ask whether anyone is in danger or needs help.')).toBeInTheDocument();
    expect(screen.getByText('Flames are visible; the surrounding area is not shown.')).toBeInTheDocument();
    expect(screen.getByText(/AI interpretation is incomplete/)).toBeInTheDocument();
    expect(screen.queryByText(/verification_limited_scene/)).not.toBeInTheDocument();
  });

  it('keeps reported danger visible ahead of negative answers', () => {
    const facts = ['injured', 'entrapment', 'current_fire'].map((field, index) => ({...assessment.facts[0],fact_id:`no-${index}`,field,value:'no'}));
    render(<ResponseRequirementsPanel assessment={{...assessment,facts:[...facts,assessment.facts[0]]}} />);
    const information = screen.getByRole('region', {name:'Information available'});
    expect(within(information).getAllByRole('listitem')[0]).toHaveTextContent('Someone unresponsive');
    expect(within(information).getAllByRole('listitem')[0]).toHaveTextContent('rider · Yes');
    expect(within(information).getByText('1 more resident answer')).toBeInTheDocument();
  });

  it('shows a saved flood drill as history and attributes text-only hazards correctly', () => {
    render(<ResponseRequirementsPanel
      assessment={{ ...assessment, priority: 'undetermined', facts: [{ ...assessment.facts[0], field: 'injured', subject: 'reported_scene', value: 'no' }] }}
      residentDescription="SIMULATION ONLY. Floodwater is blocking the road."
      evidence={{ likely_incident_type: 'flood', visible_hazards: ['Floodwater blocking the road'],
        people_potentially_affected: ['Two households moved to higher ground'] }}
      historical onAskQuestion={vi.fn()} onReviewResponse={vi.fn()}
    />);
    expect(screen.getByText('Resident reported a simulation')).toBeVisible();
    expect(screen.getByText('Recorded Agent K assessment · Needs details')).toBeVisible();
    expect(screen.getByText('The resident reported no injuries.')).toBeVisible();
    expect(screen.getByText('Hazards flagged by Agent K')).toBeVisible();
    expect(screen.getByText('Floodwater blocking the road')).toBeVisible();
    expect(screen.getByText('Two households moved to higher ground')).toBeVisible();
    expect(screen.queryByText('What the attachments suggest')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Questions for the reporter' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Review dispatch plan' })).not.toBeInTheDocument();
  });

  it('shows P2 Verify quickly and rule explanation for non-fire provisional photo hazards', () => {
    const awakeQuestion = 'Is the person awake and responding?';
    const explanation = 'An attachment suggests a serious road crash. Confirm whether it just happened at the reported location and whether anyone is unconscious, trapped, or injured.';
    render(<ResponseRequirementsPanel
      assessment={{
        ...assessment,
        priority: 'review_needed',
        facts: [],
        capabilities: [],
        matched_rules: [{ rule_id: 'AK-CRASH-02', explanation, fact_ids: ['crash-photo-1'], references: [] }],
        missing_information: ['unresponsive', 'entrapment'],
        next_questions: [awakeQuestion, 'Is anyone trapped or unable to get away?'],
      }}
      evidence={{ likely_incident_type: 'road_crash', questions_to_improve_confidence: ['What happened at this location?'] }}
    />);

    expect(screen.getByRole('heading', { name: 'P2 · Verify quickly' })).toBeVisible();
    expect(screen.getByLabelText('Incident to review')).toHaveTextContent('Possible road crash');
    expect(screen.getByLabelText('Incident to review')).toHaveTextContent(explanation);
    const questions = within(screen.getByRole('region', { name: 'Questions for the reporter' }));
    expect(questions.getAllByRole('listitem')[0]).toHaveTextContent(awakeQuestion);
  });

  it('surfaces weather, earthquake, and dark-photo inconsistencies with evidence and direct questions', () => {
    const prepare = vi.fn();
    render(<ResponseRequirementsPanel
      assessment={{ ...assessment, priority: 'undetermined', facts: [], matched_rules: [], capabilities: [],
        missing_information: ['current_fire'], next_questions: ['Is there a fire happening now?'] }}
      evidence={{
        likely_incident_type: 'fire',
        questions_to_improve_confidence: ['What is producing the fire or smoke, and is it controlled?', 'Is there a fire happening now?'],
        verification_flags: [
          {
            code: 'night_photo_during_day',
            message: 'Verification suggested: photo media-0 looks dark or possibly taken at night, while the report was submitted at 1:33 PM Philippine time.',
            evidence: ['media-0: dark or possible nighttime visual cues', 'submitted: 2026-11-22T13:33:00+08:00'],
          },
          {
            code: 'weather_inconsistent_with_flood',
            message: 'Verification suggested: local weather near this location is clear sky with only 0.0 mm of rain in the past 24 hours.',
            evidence: ['Local weather: Clear sky', 'Past 24h rainfall: 0.0 mm'],
          },
          {
            code: 'uncorroborated_earthquake_report',
            message: 'Verification suggested: no earthquake (M3.0+ within 250 km in the past 24 hours) was recorded in USGS seismic data.',
            evidence: ['USGS seismic records (250 km, 24h): 0 events M3.0+', 'Other nearby resident reports: 0'],
          },
        ],
      }}
      onAskQuestion={prepare}
    />);

    const verify = screen.getByRole('region', { name: 'Evidence to verify' });
    expect(within(verify).getByText('3 checks flagged')).toBeVisible();
    expect(within(verify).getByText(/Attachment 1 looks dark or possibly taken at night/)).toBeVisible();
    expect(within(verify).getByText('Local weather conflicts with flooding')).toBeVisible();
    expect(within(verify).getByText('Local weather: Clear sky')).toBeVisible();
    expect(within(verify).getByText('Past 24h rainfall: 0.0 mm')).toBeVisible();
    expect(within(verify).getByText('No earthquake recorded or corroborated nearby')).toBeVisible();
    expect(within(verify).getByText('USGS seismic records (250 km, 24h): 0 events M3.0+')).toBeVisible();
    expect(within(verify).getByText('Other nearby resident reports: 0')).toBeVisible();

    fireEvent.click(within(verify).getByRole('button', {
      name: /Prepare verification question: Local weather has been clear/,
    }));
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining('Local weather has been clear'));

    const questions = screen.getByRole('region', { name: 'Questions for the reporter' });
    expect(within(questions).getByText('What is producing the fire or smoke, and is it controlled?')).toBeVisible();
    expect(within(questions).queryByText('Is there a fire happening now?')).not.toBeInTheDocument();
  });

  it('renders dynamic Gemini contradictions with evidence chips, merges overlapping flag topics, and shows corroborating context', () => {
    render(<ResponseRequirementsPanel
      assessment={{ ...assessment, priority: 'undetermined', facts: [], matched_rules: [], capabilities: [],
        missing_information: ['injured'], next_questions: ['Is anyone injured?'] }}
      evidence={{
        likely_incident_type: 'fire',
        questions_to_improve_confidence: [
          'When did you capture this photo, and is the fire still burning at Barangay V?',
          'Your previous two fire reports at this street were rejected — what is happening there right now?',
        ],
        verification_flags: [
          {
            code: 'night_photo_during_day',
            message: 'Verification suggested: photo media-0 looks dark during daytime.',
            evidence: ['media-0: dark outdoor lighting'],
          },
        ],
        contradictions: [
          'Attachment photo media-0 shows a pitch-dark street with headlights while the report was sent at 1:33 PM Philippine time. (media-0: dark sky and headlights; Local report time: 1:33 PM PHT)',
          'The reporter submitted two rejected reports at the same street in the past 7 days with no other nearby resident reports. (Past 7 days: 2 rejected reports; Other nearby resident reports: 0)',
          'Local wind is calm at 6 km/h despite the resident claiming typhoon-force gusts are fanning flames. (Local wind: 6.0 km/h; Resident text: typhoon gusts)',
        ],
        responder_considerations: [
          'Seismic context: M4.6 earthquake recorded ~18 km away 20 minutes ago.',
          'Weather context: Light rain (1.2 mm/hr), wind 6 km/h.',
          'Internal note that should not appear under corroborating local context.',
        ],
      }}
    />);

    const verify = screen.getByRole('region', { name: 'Evidence to verify' });
    // 1 merged timing card + 1 history card + 1 weather card = 3 (not 4).
    expect(within(verify).getByText('3 checks flagged')).toBeVisible();
    expect(within(verify).getByText('Photo timing needs checking')).toBeVisible();
    expect(within(verify).getByText(/Attachment 1 shows a pitch-dark street with headlights/)).toBeVisible();
    expect(within(verify).getByText('dark outdoor lighting')).toBeVisible();
    expect(within(verify).getByText('Local report time: 1:33 PM PHT')).toBeVisible();

    expect(within(verify).getByText('Database or report history check')).toBeVisible();
    expect(within(verify).getByText('Past 7 days: 2 rejected reports')).toBeVisible();
    expect(within(verify).getByText('Other nearby resident reports: 0')).toBeVisible();

    expect(within(verify).getByText('Weather or environment mismatch')).toBeVisible();
    expect(within(verify).getByText('Local wind: 6.0 km/h')).toBeVisible();

    const info = screen.getByRole('region', { name: 'Information available' });
    expect(within(info).getByText('Corroborating local context')).toBeVisible();
    expect(within(info).getByText('Seismic context: M4.6 earthquake recorded ~18 km away 20 minutes ago.')).toBeVisible();
    expect(within(info).getByText('Weather context: Light rain (1.2 mm/hr), wind 6 km/h.')).toBeVisible();
    expect(within(info).queryByText(/Internal note that should not appear/)).not.toBeInTheDocument();

    // Dynamic Gemini timing question should prevent the duplicate canned timing question from appearing.
    const questions = screen.getByRole('region', { name: 'Questions for the reporter' });
    expect(within(questions).getByText('When did you capture this photo, and is the fire still burning at Barangay V?')).toBeVisible();
    expect(within(questions).getByText('Your previous two fire reports at this street were rejected — what is happening there right now?')).toBeVisible();
    expect(within(questions).queryByText('When was this photo taken, and is the incident still happening at the reported location?')).not.toBeInTheDocument();
  });
});
