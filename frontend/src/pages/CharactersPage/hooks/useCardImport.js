import { useState, useRef } from 'react';
import { getCharactersByWorld } from '../../../core/api/characters';
import { importCharacter, importErrorMessage, importPersona, readJsonFile } from '../../../core/api/import-export';
import { listCharacterStateFields } from '../../../core/api/character-state-fields';
import { listPersonas } from '../../../core/api/personas';
import { log } from '../../../core/utils/logger.js';

// ── 角色卡 / 玩家卡导入 ────────────────────────────────────────────────────

async function refreshImportedCards(card, load, setCards) {
  try {
    setCards(await load());
  } catch (err) {
    log.warn('character.import_refresh_failed', err, {
      toast: `${card}已导入，但列表未能更新。请刷新页面，无需重复导入。`,
    });
  }
}

export function useCardImport(worldId, setCharacters, setPersonas) {
  const [importingChar, setImportingChar] = useState(false);
  const [importingPersona, setImportingPersona] = useState(false);
  const charImportRef = useRef(null);
  const personaImportRef = useRef(null);

  async function handleImportCharFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportingChar(true);
    try {
      const data = await readJsonFile(file);
      const stateValues = data.character_state_values;
      if (stateValues && stateValues.length > 0) {
        const fields = await listCharacterStateFields(worldId);
        const worldFieldKeys = new Set(fields.map((f) => f.field_key));
        const incompatibleKeys = stateValues
          .filter((sv) => !worldFieldKeys.has(sv.field_key))
          .map((sv) => sv.field_key);
        if (incompatibleKeys.length > 0) {
          log.error('character.import.incompatible', null, { toast: `导入失败：该角色卡包含与当前世界不兼容的状态字段：${incompatibleKeys.join('、')}。请在同一世界中导入。` });
          return;
        }
      }
      await importCharacter(worldId, data);
      await refreshImportedCards('角色卡', () => getCharactersByWorld(worldId), setCharacters);
    } catch (err) {
      log.error('character.import_failed', err, { toast: importErrorMessage(err, '当前世界的角色列表') });
    } finally {
      setImportingChar(false);
      e.target.value = '';
    }
  }

  async function handleImportPersonaFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportingPersona(true);
    try {
      const data = await readJsonFile(file);
      await importPersona(worldId, data);
      await refreshImportedCards('玩家卡', () => listPersonas(worldId), setPersonas);
    } catch (err) {
      log.error('character.import_failed', err, { toast: importErrorMessage(err, '当前世界的「我扮演」列表') });
    } finally {
      setImportingPersona(false);
      e.target.value = '';
    }
  }

  return {
    importingChar,
    importingPersona,
    charImportRef,
    personaImportRef,
    handleImportCharFile,
    handleImportPersonaFile,
  };
}
