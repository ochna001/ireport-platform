import fs from 'fs';
import path from 'path';

const read = (relativePath: string) => fs.readFileSync(
  path.join(__dirname, '../../..', relativePath),
  'utf8',
);

describe('current resident surfaces follow the selected app language', () => {
  it('localizes the redesigned Home and Report Details screens', () => {
    const home = read('app/(tabs)/index.tsx');
    const details = read('app/incident-details.tsx');

    expect(home).toContain("useLanguage()");
    expect(home).toContain("t('home.captureScene')");
    expect(home).toContain("t('home.trackReports')");
    expect(details).toContain("useLanguage()");
    expect(details).toContain("t('details.quickCheck')");
    expect(details).toContain("t('details.reportDetails')");
  });

  it('uses the selected language as the default for a new assistant conversation', () => {
    const chat = read('app/(tabs)/chat-report.tsx');

    expect(chat).toContain('const { language: appLanguage } = useLanguage()');
    expect(chat).toContain("appLanguage === 'tl' ? 'fil' : 'en'");
  });

  it('falls back to English instead of showing missing translation keys', () => {
    const provider = read('contexts/LanguageProvider.tsx');

    expect(provider).toContain('translations[language][key] || translations.en[key] || key');
  });
});
