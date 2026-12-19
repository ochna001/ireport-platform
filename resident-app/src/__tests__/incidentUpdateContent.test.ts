import { parseIncidentUpdateText } from '../../lib/incidentUpdateContent';

describe('parseIncidentUpdateText', () => {
  it('extracts image attachments while preserving surrounding message text', () => {
    const imageUrl = 'https://example.test/storage/follow-up.jpg';

    expect(parseIncidentUpdateText(`Attached follow-up evidence: ${imageUrl}`)).toEqual([
      { type: 'text', value: 'Attached follow-up evidence: ' },
      { type: 'image', value: imageUrl },
    ]);
  });

  it('keeps non-image links clickable and preserves punctuation', () => {
    const imageUrl = 'https://example.test/photo.png';
    const documentUrl = 'https://example.test/report';

    expect(parseIncidentUpdateText(`See ${imageUrl}, then ${documentUrl}.`)).toEqual([
      { type: 'text', value: 'See ' },
      { type: 'image', value: imageUrl },
      { type: 'text', value: ', then ' },
      { type: 'link', value: documentUrl },
      { type: 'text', value: '.' },
    ]);
  });
});
