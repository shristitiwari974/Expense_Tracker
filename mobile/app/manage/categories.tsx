import { useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { View } from 'react-native';
import { categories } from '../../src/api/endpoints';
import type { Category } from '../../src/api/types';
import { useCategories } from '../../src/data';
import { errorMessage } from '../../src/format';
import { Banner, Button, Chip, Divider, ErrorState, Field, Loading, Row, Screen, Section, Segmented, Sheet, Text } from '../../src/ui/components';
import { space } from '../../src/ui/theme';

const COLORS = ['#1F5C4A', '#3B5BDB', '#B4232A', '#9A6700', '#7048E8', '#0C8599', '#5C5F66'];

export default function Categories() {
  const qc = useQueryClient();
  const [kind, setKind] = useState<'expense' | 'income'>('expense');
  const list = useCategories(kind, true);
  const [editing, setEditing] = useState<{ cat: Category | null; name: string; color: string | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => qc.invalidateQueries({ queryKey: ['categories'] });

  async function save() {
    if (!editing) return;
    if (!editing.name.trim()) return setErr('Enter a name.');
    setBusy(true);
    setErr(null);
    try {
      if (editing.cat) await categories.update(editing.cat.id, { name: editing.name.trim(), color: editing.color, version: editing.cat.version });
      else await categories.create({ kind, name: editing.name.trim(), color: editing.color ?? undefined });
      await refresh();
      setEditing(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function setArchived(cat: Category, archived: boolean) {
    setBusy(true);
    try {
      await (archived ? categories.archive(cat.id) : categories.restore(cat.id));
      await refresh();
      setEditing(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const active = (list.data ?? []).filter((c) => !c.is_archived);
  const archived = (list.data ?? []).filter((c) => c.is_archived);
  const row = (c: Category) => (
    <React.Fragment key={c.id}>
      <Row title={c.name} subtitle={c.is_system ? 'Built-in' : 'Custom'}
        left={<View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: c.color ?? '#999' }} />}
        onPress={c.is_system ? undefined : () => { setErr(null); setEditing({ cat: c, name: c.name, color: c.color }); }}
        right={c.is_system ? <Chip label="Default" /> : <Text muted>›</Text>} />
      <Divider />
    </React.Fragment>
  );

  return (
    <Screen>
      <Segmented options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }]} value={kind} onChange={setKind} />
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : (
        <>
          <Section title="Active">{active.map(row)}</Section>
          {archived.length ? <Section title="Archived">{archived.map(row)}</Section> : null}
        </>
      )}
      <Text v="small" muted style={{ marginTop: space.md }}>
        Built-in categories can't be renamed or removed. Archiving keeps past entries intact and hides the category from new ones.
      </Text>
      <Button title={`Add ${kind} category`} onPress={() => { setErr(null); setEditing({ cat: null, name: '', color: COLORS[0] }); }} style={{ marginTop: space.lg }} />

      <Sheet visible={!!editing} onClose={() => setEditing(null)} title={editing?.cat ? 'Edit category' : 'New category'}>
        {editing ? (
          <>
            {err ? <Banner text={err} tone="danger" /> : null}
            <Field label="Name" value={editing.name} onChangeText={(s) => setEditing({ ...editing, name: s })} maxLength={40} />
            <Text v="label" muted style={{ marginBottom: space.sm }}>Colour</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: space.md }}>
              {COLORS.map((col) => (
                <Chip key={col} label={editing.color === col ? '● Selected' : '●'} selected={editing.color === col}
                  onPress={() => setEditing({ ...editing, color: col })} />
              ))}
            </View>
            <Button title="Save" onPress={save} loading={busy} />
            {editing.cat ? (
              <Button title={editing.cat.is_archived ? 'Restore' : 'Archive'} kind="ghost" style={{ marginTop: space.sm }}
                onPress={() => setArchived(editing.cat!, !editing.cat!.is_archived)} />
            ) : null}
          </>
        ) : null}
      </Sheet>
    </Screen>
  );
}
