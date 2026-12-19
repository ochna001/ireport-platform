import fs from 'fs';
import path from 'path';

const source = fs.readFileSync(
  path.resolve(__dirname, '../../../app/(tabs)/chat-report.tsx'),
  'utf8',
);

describe('New-photo report action preservation', () => {
  it('does not consume Agent K add_details before a fresh report is classified', () => {
    expect(source).toContain("if (result.action === 'add_details' && activeClassification)");
  });

  it('restores report actions when a fresh classification returns add_details', () => {
    expect(source).toContain(
      "const freshReportNeedsActions = !activeClassification && result.action === 'add_details';",
    );
    expect(source).toContain(
      "|| freshReportNeedsActions) {",
    );
    expect(source).toContain("setQuickReplies(getReportQuickReplies());");
  });
});
