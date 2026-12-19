import { Alert, Platform } from 'react-native';
import { getAgentKV2Client } from './agentKV2Runtime';
import type { PhotoProvenance } from './photoProvenance';

export async function reviewIncidentAttachments(
  reference: string,
  urls: readonly string[],
  filipino: boolean,
  photoProvenance: Readonly<Record<string, PhotoProvenance>> = {},
) {
  const client = getAgentKV2Client();
  const recordRequired = Object.keys(photoProvenance).length > 0;
  let warning: 'credibility' | 'non_emergency' | 'unavailable' | null = null;
  let reviewServiceReachable = true;
  try {
    const result = recordRequired
      ? await client.reviewIncidentMedia(reference, urls, false, photoProvenance)
      : await client.reviewIncidentMedia(reference, urls);
    warning = result.warning ?? null;
  } catch (error) {
    if (recordRequired) {
      throw new Error(filipino
        ? 'Hindi naitala ang pinagmulan ng larawan. Pakisubukan ulit.'
        : 'Could not save the photo source. Please try again.');
    }
    console.warn('[reviewIncidentAttachments] Agent K media review unavailable:', error);
    warning = 'unavailable';
    reviewServiceReachable = false;
  }
  if (!warning) return true;
  const detail = {
    credibility: filipino ? 'Maaaring gawa-gawa o mapanlinlang ang media.' : 'Agent K flagged the media as possibly staged, synthetic, or misleading.',
    non_emergency: filipino ? 'Maaaring walang emergency na ipinapakita sa media.' : 'Agent K flagged the media as possibly unrelated to an emergency.',
    unavailable: filipino ? 'Hindi makonekta sa Agent K para suriin ang media.' : 'Agent K media review is temporarily unavailable.',
  }[warning];
  const title = filipino ? 'Suriin ang naka-attach na media' : 'Review the attached media';
  const body = detail + (filipino
    ? ' Maaaring maparusahan ang sadyang maling pag-uulat. Ipapadala mo pa rin ba ito?'
    : ' Knowingly filing a false report may be punishable under applicable law. Send it anyway?');
  const accepted = Platform.OS === 'web'
    ? (typeof window !== 'undefined' && typeof window.confirm === 'function'
      ? window.confirm(`${title}\n\n${body}`)
      : false)
    : await new Promise<boolean>(resolve => Alert.alert(
      title,
      body,
      [
        { text: filipino ? 'Bumalik' : 'Go back', style: 'cancel', onPress: () => resolve(false) },
        { text: filipino ? 'Ipadala pa rin' : 'Send anyway', onPress: () => resolve(true) },
      ],
      { cancelable: false },
    ));
  if (accepted && reviewServiceReachable) {
    const acknowledgement = client.reviewIncidentMedia(reference, urls, true);
    if (recordRequired) await acknowledgement;
    else await acknowledgement.catch(() => undefined);
  }
  return accepted;
}
