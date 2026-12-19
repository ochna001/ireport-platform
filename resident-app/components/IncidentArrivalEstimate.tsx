import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { Design, DesignStatus } from '../constants/designTokens';
import { useLanguage } from '../contexts/LanguageProvider';
import { useResidentDesignScale } from '../hooks/useResidentDesignScale';
import { supabase } from '../lib/supabase';

type ArrivalEstimate =
  | { state: 'en_route'; duration_seconds: number | null; updated_at: string }
  | { state: 'arrived'; arrived_at: string | null };

export default function IncidentArrivalEstimate({ incidentId }: { incidentId: string }) {
  const { language } = useLanguage();
  const { value, font } = useResidentDesignScale();
  const [eta, setEta] = useState<ArrivalEstimate | null>(null);
  const [now, setNow] = useState(Date.now);

  useFocusEffect(useCallback(() => {
    let active = true;
    let busy = false;
    const refresh = async () => {
      setNow(Date.now());
      if (busy) return;
      busy = true;
      try {
        const { data, error } = await supabase.rpc('get_incident_arrival_eta', { p_incident_id: incidentId });
        if (active && !error) setEta(data as ArrivalEstimate | null);
      } catch {
        // A missed refresh must never keep the old estimate on screen indefinitely.
      } finally {
        busy = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 15_000);
    return () => { active = false; clearInterval(timer); };
  }, [incidentId]));

  if (!eta) return null;
  const tagalog = language === 'tl';
  let title: string;
  let description: string | null = null;
  if (eta.state === 'arrived') {
    title = tagalog ? 'Nakarating na ang response team' : 'The response team has arrived';
    if (eta.arrived_at) {
      description = new Date(eta.arrived_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    }
  } else {
    const ageSeconds = Math.max(0, (now - Date.parse(eta.updated_at)) / 1000);
    const fresh = Number.isFinite(ageSeconds) && ageSeconds < 90 && eta.duration_seconds != null;
    if (fresh) {
      const minutes = Math.max(1, Math.ceil(((eta.duration_seconds ?? 0) - ageSeconds) / 60));
      title = tagalog ? `Tinatayang pagdating · ${minutes} min` : `Estimated arrival · about ${minutes} min`;
      description = tagalog ? 'Maaaring magbago ang tantiya habang bumibiyahe ang team.' : 'This estimate may change while the team is on the way.';
    } else {
      title = tagalog ? 'Wala pang bagong tantiya ng pagdating' : 'Arrival estimate unavailable';
    }
  }

  return <View style={{ marginTop: value(10), padding: value(10), borderRadius: value(10), backgroundColor: DesignStatus.teal.bg }}>
    <Text style={{ fontSize: font(11), fontWeight: '800', color: Design.ink }}>{title}</Text>
    {description && <Text style={{ marginTop: value(3), fontSize: font(9.5), color: Design.muted }}>{description}</Text>}
  </View>;
}
