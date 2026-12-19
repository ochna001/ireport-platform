import { detectIntent } from '../../lib/chatKeywords';

describe('chat keyword intent detection', () => {
  it.each(['cancel', 'wag na', 'huwag na', 'kanselahin'])(
    'recognizes "%s" as a cancellation request',
    (text) => {
      expect(detectIntent(text)).toEqual({ intent: 'cancel' });
    },
  );

  it.each(['hi', 'hello', 'hey', 'good morning', 'magandang umaga', 'musta', 'kamusta'])(
    'recognizes "%s" as a greeting',
    (text) => {
      expect(detectIntent(text)).toEqual({ intent: 'greeting' });
    },
  );
});
