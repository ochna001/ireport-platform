import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Colors } from '../../constants/colors';
import { Label, Radius, Separator, Spacing, Type } from '../../constants/theme';
import { formatPhilippineMobileNumber } from '../../lib/inputValidation';

export interface GuestInfoValues {
  name: string;
  age: string;
  phone: string;
}

interface GuestInfoCardProps {
  initialValues?: Partial<GuestInfoValues>;
  onSubmit: (values: GuestInfoValues) => void;
  onCancel: () => void;
  enabled?: boolean;
}

export default function GuestInfoCard({ initialValues, onSubmit, onCancel, enabled = true }: GuestInfoCardProps) {
  const [name, setName] = useState(initialValues?.name || '');
  const [age, setAge] = useState(initialValues?.age || '');
  const [phone, setPhone] = useState(initialValues?.phone || '');
  const [anonymous, setAnonymous] = useState((initialValues?.name || '').toLowerCase() === 'anonymous');

  const submit = () => {
    if (!enabled) return;
    onSubmit({
      name: anonymous ? 'Anonymous' : name.trim(),
      age: age.replace(/[^0-9]/g, ''),
      phone: phone.replace(/[^0-9]/g, ''),
    });
  };

  return (
    <View style={styles.card} accessibilityRole="summary">
      <Text style={styles.title}>A few details before we send this</Text>
      <Text style={styles.subtitle}>Your name, age, and phone number help us file the report and let the agency follow up.</Text>

      <Text style={styles.label}>Name</Text>
      {anonymous ? (
        <View style={styles.anonymousValue}>
          <Text style={styles.anonymousText}>Anonymous</Text>
        </View>
      ) : (
        <TextInput
          testID="guest-name-input"
          value={name}
          onChangeText={setName}
          editable={enabled}
          placeholder="Your name"
          placeholderTextColor={Label.quaternary}
          style={styles.input}
          autoCapitalize="words"
        />
      )}
      <Pressable testID="guest-anonymous-button" disabled={!enabled} onPress={() => setAnonymous((value) => !value)} style={styles.linkButton}>
        <Text style={styles.linkText}>{anonymous ? 'Use my name instead' : 'Submit as Anonymous'}</Text>
      </Pressable>

      <Text style={styles.label}>Age</Text>
      <TextInput
        testID="guest-age-input"
        value={age}
        onChangeText={(value) => setAge(value.replace(/[^0-9]/g, ''))}
        placeholder="Enter age"
        placeholderTextColor={Label.quaternary}
        style={styles.input}
        keyboardType="number-pad"
        maxLength={3}
        editable={enabled}
      />

      <Text style={styles.label}>Phone number</Text>
      <TextInput
        testID="guest-phone-input"
        value={formatPhilippineMobileNumber(phone)}
        onChangeText={(value) => setPhone(value.replace(/[^0-9]/g, ''))}
        placeholder="09XX XXX XXXX"
        placeholderTextColor={Label.quaternary}
        style={styles.input}
        keyboardType="phone-pad"
        maxLength={13}
        editable={enabled}
      />

      <View style={styles.actions}>
        <Pressable
          testID="guest-cancel-button"
          disabled={!enabled}
          onPress={onCancel}
          style={({ pressed }) => [styles.secondaryButton, pressed && styles.buttonPressed]}
          accessibilityRole="button"
        >
          <Text style={styles.secondaryText}>Cancel</Text>
        </Pressable>
        <Pressable
          testID="guest-continue-button"
          disabled={!enabled}
          onPress={submit}
          style={({ pressed }) => [styles.primaryButton, pressed && styles.buttonPressed]}
          accessibilityRole="button"
        >
          <Text style={styles.primaryText}>Continue</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginLeft: 48,
    marginRight: 18,
    marginVertical: Spacing.sm,
    padding: Spacing.lg,
    borderRadius: Radius.lg,
    backgroundColor: Colors.white,
  },
  title: { ...Type.t2Emphasized, color: Label.primary, marginBottom: Spacing.xs },
  subtitle: { ...Type.b2, color: Label.secondary, marginBottom: Spacing.md },
  label: { ...Type.c1Emphasized, color: Label.secondary, marginTop: Spacing.sm, marginBottom: Spacing.xs },
  input: {
    minHeight: 44,
    borderWidth: 1,
    borderColor: Separator,
    borderRadius: Radius.sm,
    paddingHorizontal: Spacing.md,
    ...Type.b1,
    color: Label.primary,
    backgroundColor: Colors.white,
  },
  anonymousValue: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: Spacing.md,
    borderWidth: 1,
    borderColor: Separator,
    borderRadius: Radius.sm,
    backgroundColor: Colors.white,
  },
  anonymousText: { ...Type.b1, color: Label.primary },
  linkButton: { minHeight: 36, justifyContent: 'center', alignSelf: 'flex-start' },
  linkText: { ...Type.b2Emphasized, color: Colors.primary },
  actions: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.lg },
  primaryButton: { flex: 1, minHeight: 44, borderRadius: Radius.sm, backgroundColor: Colors.primary, alignItems: 'center', justifyContent: 'center' },
  secondaryButton: { minHeight: 44, paddingHorizontal: Spacing.lg, borderRadius: Radius.sm, borderWidth: 1, borderColor: Separator, alignItems: 'center', justifyContent: 'center' },
  buttonPressed: { opacity: 0.85, transform: [{ scale: 0.98 }] },
  primaryText: { ...Type.b1Emphasized, color: Colors.white },
  secondaryText: { ...Type.b1Emphasized, color: Label.primary },
  skipButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
});
