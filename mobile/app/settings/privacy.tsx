import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import React, { useState } from 'react';
import { auth, users } from '../../src/api/endpoints';
import { useAuth } from '../../src/auth/AuthProvider';
import { errorMessage } from '../../src/format';
import { Banner, Button, Field, Screen, Section, Text } from '../../src/ui/components';
import { space } from '../../src/ui/theme';

export default function Privacy() {
  const { signOut } = useAuth();
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState<{ text: string; tone: 'info' | 'danger' } | null>(null);
  const [busy, setBusy] = useState<'export' | 'delete' | 'confirm' | null>(null);
  const [deletion, setDeletion] = useState<{ token: string; phrase: string; scope: string[]; notice: string } | null>(null);
  const [typed, setTyped] = useState('');

  async function exportData() {
    if (!password) return setMsg({ text: 'Enter your password to confirm it is you.', tone: 'danger' });
    setBusy('export');
    setMsg(null);
    try {
      await auth.reauthenticate(password);
      const json = await users.exportData();
      // Written to the app's private cache, handed to the system share sheet, then deleted.
      const file = new File(Paths.cache, `expense-tracker-export-${Date.now()}.json`);
      file.create({ overwrite: true });
      file.write(json);
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(file.uri, { mimeType: 'application/json', dialogTitle: 'Save your data export' });
      }
      file.delete();
      setMsg({ text: 'Export ready. Keep the file somewhere safe — it contains your full financial history.', tone: 'info' });
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  }

  async function startDeletion() {
    if (!password) return setMsg({ text: 'Enter your password first.', tone: 'danger' });
    setBusy('delete');
    setMsg(null);
    try {
      const r = await users.requestDeletion(password);
      setDeletion({ token: r.confirmation_token, phrase: r.confirm_phrase, scope: r.scope, notice: r.retention_notice });
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  }

  async function confirmDeletion() {
    if (!deletion || typed !== deletion.phrase) return;
    setBusy('confirm');
    try {
      await users.confirmDeletion(deletion.token, typed);
      await signOut({ remote: false, notice: 'Your account was deleted.' });
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'danger' });
      setBusy(null);
    }
  }

  return (
    <Screen>
      {msg ? <Banner text={msg.text} tone={msg.tone} /> : null}
      <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password"
        hint="Required for export and deletion." />
      <Section title="Export">
        <Text muted style={{ marginBottom: space.md }}>Download everything we store about you as a JSON file.</Text>
        <Button title="Export my data" kind="secondary" onPress={exportData} loading={busy === 'export'} />
      </Section>
      <Section title="Delete account">
        {!deletion ? (
          <>
            <Text muted style={{ marginBottom: space.md }}>Permanently deletes your account and all financial records. This cannot be undone.</Text>
            <Button title="Delete my account…" kind="danger" onPress={startDeletion} loading={busy === 'delete'} />
          </>
        ) : (
          <>
            <Banner tone="danger" text={`This will permanently delete: ${deletion.scope.join(', ')}.`} />
            <Text v="small" muted style={{ marginBottom: space.md }}>{deletion.notice}</Text>
            <Field label={`Type “${deletion.phrase}” to confirm`} value={typed} onChangeText={setTyped} autoCapitalize="characters" autoCorrect={false} />
            <Button title="Permanently delete" kind="danger" onPress={confirmDeletion} disabled={typed !== deletion.phrase} loading={busy === 'confirm'} />
            <Button title="Cancel" kind="ghost" onPress={() => { setDeletion(null); setTyped(''); }} style={{ marginTop: space.sm }} />
          </>
        )}
      </Section>
    </Screen>
  );
}
