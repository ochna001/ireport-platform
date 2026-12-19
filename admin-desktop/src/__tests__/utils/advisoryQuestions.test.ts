import { describe, expect, it } from 'vitest';
import { selectAdvisoryQuestions } from '../../shared/advisoryQuestions';
import type { ResponseRequirements } from '../../shared/responseRequirements';

const response: ResponseRequirements = {
  rules_version:'test',input_snapshot_hash:'test',created_at:'2026-10-23T00:00:00Z',
  priority:'undetermined',assessment_state:'provisional',requires_prompt_review:true,facts:[],matched_rules:[],
  capabilities:[],missing_information:['people_at_risk','injured'],
  next_questions:['Is anyone currently in danger at the scene?','Is anyone injured or experiencing pain?'],
  verification_flags:[],advisory_only:true,
};
const fact = (field:string, value:string) => ({fact_id:field,field,value,source_id:'resident:1',quote:'Reported answer',subject:'rider',extraction:'explicit_phrase'});

describe('context-dependent advisory questions', () => {
  it('does not add a paraphrased timing question after the backend already asks it', () => {
    const question = 'When was this photo taken?';
    expect(selectAdvisoryQuestions(response, { likely_incident_type: 'public_safety', questions_to_improve_confidence: [question] },
      undefined, ['When was the photo taken?'])).toEqual([question]);
  });
  it('deduplicates fire-control questions while preserving location and injury counts', () => {
    const first = 'What is producing the fire or smoke, and is it controlled?';
    expect(selectAdvisoryQuestions(response, { likely_incident_type: 'fire', questions_to_improve_confidence: [first] }, undefined,
      ['What is burning, and is the fire currently under control?', 'Where is this located?', 'How many people are injured?']))
      .toEqual([first, 'Where is this located?', 'How many people are injured?']);
  });
  it('keeps new outside-frame context and distinct quantities', () => {
    const questions = ['What is happening now, and is anyone in danger?', 'What else is happening outside the area shown in this photo?',
      'How many people are injured?', 'How many children are injured?'];
    expect(selectAdvisoryQuestions(response, { likely_incident_type: 'public_safety', questions_to_improve_confidence: questions }))
      .toEqual(questions);
  });
  it('keeps the backend outside-frame question once for a maritime video and preserves boat details', () => {
    const outside = 'What is happening outside this tight view? Share a wider view only if safe.';
    const boatQuestions = ['How many people were on board the vessel, and are any individuals currently missing or in the water?',
      'Is the boat still in danger, and is anyone on board or in the water?'];
    const questions = selectAdvisoryQuestions(response, {
      likely_incident_type: 'maritime_incident',
      questions_to_improve_confidence: [...boatQuestions, outside],
    }, 'Video report with one short clip and no written description.',
    ['What else is happening outside the area shown here?']);
    expect(questions).toEqual([...boatQuestions, outside]);
    expect(questions.filter(question => /outside/i.test(question))).toHaveLength(1);
  });
  it.each([true, false])('does not treat photo evidence as an answered resident screen (explicit provenance: %s)', explicit => {
    const photoFact = { ...fact('public_safety_threat', 'yes'), source_id: 'photo:media-0',
      ...(explicit ? { provenance: 'candidate_observation' as const } : {}) };
    const screen = 'Is a crime or conflict being reported?';
    expect(selectAdvisoryQuestions({ ...response, facts: [photoFact] }, {
      likely_incident_type: 'public_safety', questions_to_improve_confidence: [screen],
    })).toContain(screen);
  });
  it('replaces legacy injury questions for the ordinary cup screenshot', () => {
    const questions=selectAdvisoryQuestions(response,{likely_incident_type:'normal_or_non_emergency',
      questions_to_improve_confidence:response.next_questions},'Photo report with 1 photo and no written description.');
    expect(questions).toEqual(['What happened, and what help do you need?']);
  });
  it('places Gemini scene-specific questions ahead of the fixed checklist', () => {
    expect(selectAdvisoryQuestions(response,{likely_incident_type:'fire',
      questions_to_improve_confidence:['Is the smoke from cooking or an uncontrolled fire?']})[0])
      .toBe('Is the smoke from cooking or an uncontrolled fire?');
  });
  it('keeps urgent unanswered breathing checks first despite a normal image', () => {
    const questions=selectAdvisoryQuestions({...response,priority:'immediate_review',facts:[fact('unresponsive','yes')],next_questions:['Is the rider breathing normally?']},
      {likely_incident_type:'normal_or_non_emergency',questions_to_improve_confidence:['What happened?','Is the rider awake and responding?']});
    expect(questions[0]).toBe('Is the rider breathing normally?');
    expect(questions).not.toContain('Is the rider awake and responding?');
  });
  it('uses a confident SigLIP category for older photo-only assessments', () => {
    const questions=selectAdvisoryQuestions(response,{photo_findings:[{accepted:true,incident_signals:[['fire',0.92]]}]});
    expect(questions).not.toContain('What happened, and what help do you need?');
    expect(questions).toContain('Is anyone currently in danger at the scene?');
  });
  it('does not repeat answered injury checks or suppress unanswered counts', () => {
    const questions=selectAdvisoryQuestions({...response,facts:[fact('injured','yes')]},
      {likely_incident_type:'road_crash',questions_to_improve_confidence:['Is anyone injured?','How many people are injured?']});
    expect(questions).not.toContain('Is anyone injured?');
    expect(questions).toContain('How many people are injured?');
  });
  it('retains verification questions when they are relevant to the image', () => {
    expect(selectAdvisoryQuestions(response,{likely_incident_type:'fire',questions_to_improve_confidence:['What is burning?']},undefined,
      ['When was this photo taken?'])).toEqual(['What is burning?','When was this photo taken?']);
  });
  it.each([
    ['water_rescue', 'Does the person need help in the water now, or have they already been brought to safety?'],
    ['drowning', 'Is the person out of the water, awake, and breathing normally?'],
    ['maritime_incident', 'What happened to the boat or vessel, where is it now, and how many people need help?'],
    ['emergency_transport', 'Why is urgent transport needed, and what is the patient’s condition now?'],
    ['special_emergency', 'What specific danger is happening now, and who needs immediate help?'],
  ])('provides a relevant plain-language fallback for older %s assessments', (category, question) => {
    expect(selectAdvisoryQuestions(response, { likely_incident_type: category })[0]).toBe(question);
  });
  it.each([
    ['water_distress', 'water_rescue', 'Does the person in the water need help now?', 'Where in the water is the person?'],
    ['vessel_distress', 'maritime_incident', 'Is the boat still sinking?', 'How many people are on the boat?'],
    ['emergency_transport', 'emergency_transport', 'Is emergency transport needed now?', 'Why is urgent transport needed?'],
    ['hazardous_exposure', 'special_emergency', 'Is anyone exposed to the chemical spill?', 'What chemical was spilled?'],
  ])('does not repeat an answered %s screen but keeps detail questions', (field, category, screen, detail) => {
    const questions = selectAdvisoryQuestions({ ...response, facts: [fact(field, 'yes')], next_questions: [screen] }, {
      likely_incident_type: category,
      questions_to_improve_confidence: [screen, detail],
    });
    expect(questions).not.toContain(screen);
    expect(questions).toContain(detail);
  });
  it('keeps a distress screen when resident answers conflict', () => {
    const screen = 'Does the person in the water need help now?';
    expect(selectAdvisoryQuestions({ ...response, facts: [fact('water_distress', 'yes'), fact('water_distress', 'no')], next_questions: [screen] },
      { likely_incident_type: 'water_rescue', questions_to_improve_confidence: [screen] })).toContain(screen);
  });
  it.each(['public_safety','crime','altercation','assault','robbery','theft'])('asks about current safety for %s without presuming guilt', category => {
    const questions = selectAdvisoryQuestions(response, { likely_incident_type: category });
    expect(questions[0]).toBe('What happened, is anyone in danger now, and is the situation still ongoing?');
    expect(questions.join(' ')).not.toMatch(/offender|perpetrator|criminal|guilty/i);
  });
  it.each([
    ['smoke', 'Where is the smoke coming from, and is anyone affected by it now?'],
    ['chemical_spill', 'What substance or leak is involved, and is anyone exposed or feeling unwell?'],
    ['electrical_hazard', 'What wire or equipment is damaged, and is anyone exposed to it now?'],
    ['rescue', 'Who needs help, where are they, and what is preventing them from reaching safety?'],
  ])('retains a topic-specific question for %s', (category, question) => {
    expect(selectAdvisoryQuestions(response, { likely_incident_type: category })[0]).toBe(question);
  });
  it('keeps active-violence screening open when only a general safety concern is reported', () => {
    const known = 'Is a crime or conflict being reported?';
    const active = 'Is anyone being threatened with a weapon now?';
    const questions = selectAdvisoryQuestions({ ...response, facts: [fact('public_safety_threat', 'yes')], next_questions: [known, active] }, {
      likely_incident_type: 'public_safety', questions_to_improve_confidence: [known, active, 'What happened?'],
    });
    expect(questions).not.toContain(known);
    expect(questions).toContain(active);
    expect(questions).toContain('What happened?');
  });
});
