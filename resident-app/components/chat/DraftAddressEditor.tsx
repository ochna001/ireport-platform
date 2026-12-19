import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Design, DesignStatus } from '../../constants/designTokens';

export default function DraftAddressEditor({ initialAddress, onCancel, onSave }: {
  initialAddress: string;
  onCancel: () => void;
  onSave: (address: string) => Promise<void>;
}) {
  const [address, setAddress] = useState(initialAddress);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    if (saving || !address.trim()) return;
    setSaving(true);
    setError('');
    try { await onSave(address.trim()); }
    catch { setError('Could not save the address. Your changes are still here. Please try again.'); }
    finally { setSaving(false); }
  };
  return (
    <Modal transparent animationType="fade" onRequestClose={() => { if (!saving) onCancel(); }}>
      <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.container}>
          <View style={styles.card} accessibilityViewIsModal>
            <Text style={styles.title}>Edit incident address</Text>
            <Text style={styles.body}>Add the street or purok, barangay, and municipality where the incident happened.</Text>
            <TextInput accessibilityLabel="Incident address" style={styles.input} value={address}
              onChangeText={setAddress} editable={!saving} multiline autoFocus maxLength={500}
              placeholder="Street / purok, barangay, municipality" placeholderTextColor={Design.muted} />
            <Text style={styles.body}>This changes the written address. The GPS map pin stays in the same place.</Text>
            {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
            <Pressable accessibilityRole="button" disabled={saving || !address.trim()} onPress={save}
              style={[styles.save, (saving || !address.trim()) && { opacity: 0.5 }]}>
              <Text style={styles.saveText}>{saving ? 'Saving…' : 'Save address'}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={saving} onPress={onCancel} style={styles.cancel}>
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: Design.evidence },
  container: { flexGrow: 1, justifyContent: 'center', padding: 24 },
  card: { padding: 24, borderRadius: 18, backgroundColor: Design.card, gap: 16 },
  title: { fontSize: 22, fontWeight: '700', color: Design.ink },
  body: { fontSize: 16, color: Design.muted },
  input: { minHeight: 100, borderWidth: 1, borderColor: Design.accent, borderRadius: 12, padding: 14, color: Design.ink, fontSize: 18, textAlignVertical: 'top' },
  error: { color: DesignStatus.red.fg, fontSize: 16 },
  save: { minHeight: 48, padding: 14, alignItems: 'center', backgroundColor: Design.accent, borderRadius: 12 },
  saveText: { color: Design.card, fontSize: 18, fontWeight: '600' },
  cancel: { minHeight: 48, padding: 12, alignItems: 'center' },
  cancelText: { color: Design.brand, fontSize: 18 },
});
