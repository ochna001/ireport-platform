"""Review routing must retain useful domains without declaring an emergency."""
from types import SimpleNamespace

from agent_k_core.models import VisionPhotoObservation

import pytest

from agent_k_core.intake_routing import suggest_intake
from test_intake_routing import with_report


def photo(text, accepted=True):
    return VisionPhotoObservation(media_id='media-0', accepted=accepted, grounded_description=text)


@pytest.mark.parametrize('text,agency', [
    ('The image shows a mock physical confrontation beside a brick wall.', 'pnp'),
    ('A young woman is extending her fist toward a young man who is leaning back against a brick wall.', 'pnp'),
    ('Two people are fighting in what may be a staged scene.', 'pnp'),
    ('A possible assault is depicted; currentness is unknown.', 'pnp'),
    ('A man points a gun toward another person.', 'pnp'),
    ('A woman punches a man.', 'pnp'),
    ('A person is stealing a bicycle.', 'pnp'),
    ('A body-shaped bundle is propped against the wall.', 'pnp'),
    ('Flames are visible in a tightly cropped image.', 'bfp'),
    ('Smoke is visible but its source and currentness are unclear.', 'bfp'),
    ('A house on fire is shown in a possibly synthetic photograph.', 'bfp'),
    ('A flooded street is visible; it may be an old image.', 'mdrrmo'),
    ('A vehicle collision may be staged for a drill.', 'mdrrmo'),
    ('An injured person is shown in what may be a first aid drill.', 'mdrrmo'),
    ('A collapsed building is shown without location context.', 'mdrrmo'),
    ('A live wire is lying beside a road.', 'mdrrmo'),
    ('A fallen tree is blocking the street.', 'mdrrmo'),
    ('Cooking smoke is present and an uncontrolled fire is spreading.', 'bfp'),
])
def test_unknown_assessment_keeps_grounded_review_domain_without_promoting_urgency(text, agency):
    assessment = with_report('Photo report with 1 photo and no written description.')
    original = assessment.response_requirements.model_dump()
    result = suggest_intake(assessment, photo_observations=(photo(text),))
    assert result.agency == agency
    assert result.provisional and result.required_capabilities == ()
    assert result.evidence and all(source == 'photo:media-0' and quote in text for source, quote in result.evidence)
    assert assessment.response_requirements.model_dump() == original
    assert assessment.likely_incident_type == 'unknown'


@pytest.mark.parametrize('text', [
    'A plastic cup filled with water is sitting on a table.',
    'A fire truck is parked outside a fire station.',
    'Smoke from cooking is rising from a stove.',
    'Smoke-like clouds are visible above the horizon.',
    'A fire safety poster is mounted on a wall.',
    'A controlled bonfire burns in a campsite.',
    'There is no fire or smoke in the picture.',
    'The image does not show an actual assault.',
    'A person is not injured and has no bleeding.',
    'Could this show a flood?',
    'A video game shows a house on fire.',
    'The television screen depicts a violent physical confrontation.',
    'Two men wearing boxing gloves are punching each other in a boxing match.',
    'People are fighting a fire beside a fire truck.',
])
def test_ordinary_negative_question_or_playback_pixels_do_not_invent_a_route(text):
    assert suggest_intake(with_report(''), photo_observations=(photo(text),)).agency is None


@pytest.mark.parametrize('text,agency', [
    ('Baka may sunog sa bahay.', 'bfp'),
    ('May nagsusuntukan dito.', 'pnp'),
    ('May nanununtok dito.', 'pnp'),
    ('May nag-aaway sa labas.', 'pnp'),
    ('May baha sa kalsada.', 'mdrrmo'),
    ('May banggaan dito.', 'mdrrmo'),
    ('Maybe there is an altercation outside.', 'pnp'),
])
def test_uncertain_resident_incident_account_can_select_a_reviewing_desk(text, agency):
    result = suggest_intake(with_report(''), resident_sources=(('description', text),))
    assert result.agency == agency and result.provisional


@pytest.mark.parametrize('text', ['What if there is a fire?', 'Is anyone injured?', 'There was a flood yesterday.',
    'Halimbawa may sunog.', 'Walang nasaktan.', 'No people are fighting.'])
def test_question_hypothetical_historical_or_negative_account_is_not_a_current_routing_signal(text):
    assert suggest_intake(with_report(''), resident_sources=(('description', text),)).agency is None


def test_alternative_interpretations_and_raw_agency_suggestion_alone_are_not_enough():
    assessment = with_report('')
    assessment.alternative_interpretations = ('The image could depict assault or a fire.',)
    assessment.supporting_context = ('A nearby historical report describes an assault.',)
    assessment.recommended_agency = 'pnp'
    assert suggest_intake(assessment, photo_observations=(photo('A plastic cup on a table.'),)).agency is None


def test_rejected_photo_and_failed_assessment_cannot_supply_unvalidated_context():
    assessment = with_report('', category='fire', accepted=False)
    assert suggest_intake(assessment, photo_observations=(photo('A house on fire.', False),)).agency is None


def test_staging_and_currentness_flags_survive_review_selection():
    assessment = with_report('')
    flags = (SimpleNamespace(code='photo_may_show_staged_scene'), SimpleNamespace(code='photo_timestamp_inconsistent'))
    assessment.verification_flags = flags
    result = suggest_intake(assessment, photo_observations=(photo('A mock physical confrontation is shown.'),))
    assert result.agency == 'pnp' and assessment.verification_flags == flags


def test_photo_domain_can_route_during_contextual_provider_failure():
    assert suggest_intake(with_report('', accepted=False), photo_observations=(photo('A physical altercation is visible.'),)).agency == 'pnp'


def test_reported_life_threat_keeps_primary_agency_and_adds_review_collaboration():
    result = suggest_intake(with_report('The person is unconscious.'), photo_observations=(photo('A physical altercation is shown.'),))
    assert result.agency == 'mdrrmo'
    assert result.supporting_agencies == ('pnp',)
    assert result.required_capabilities == ('ems',)


@pytest.mark.parametrize('capability,agency', [('hazmat','bfp'), ('traffic_control','pnp'),
    ('evacuation','mdrrmo'), ('disaster_coordination','mdrrmo'), ('debris_clearance','mdrrmo')])
def test_previously_unhandled_sourced_capabilities_do_not_fall_into_general_review(capability, agency):
    assessment = with_report('')
    assessment.response_requirements = SimpleNamespace(capabilities=(SimpleNamespace(capability=capability),), priority='review_needed')
    result = suggest_intake(assessment)
    assert result.agency == agency and result.required_capabilities == (capability,)


def test_multiple_grounded_domains_keep_supporting_agencies_visible():
    result = suggest_intake(with_report(''), photo_observations=(photo('Flames at the building. An injured person is nearby. People are fighting outside.'),))
    assert result.agency == 'bfp' and result.supporting_agencies == ('mdrrmo','pnp')


def test_normal_scene_does_not_cancel_a_separate_resident_report():
    assessment = with_report('', category='normal_or_non_emergency')
    result = suggest_intake(assessment, resident_sources=(('description','May nagsusuntukan dito.'),),
        photo_observations=(photo('A plastic cup of water.'),))
    assert result.agency == 'pnp'
