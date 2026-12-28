import { reactive } from 'vue';
import { getContext, type STContext } from '@/st/context';
import { CHAR_TAG_FIELDS } from './charTags';
import type { FieldValues, MvuChoice } from '@/autoTag/mvu';

export type PortraitMode = 'auto' | 'mvu' | 'manual';
export interface PortraitSettings {
  mode: PortraitMode;
  follow: boolean;
  outfit: boolean;
  state: boolean;
  choices: MvuChoice[];
  pins: { name: string; fields: FieldValues }[];
}
const key = 'baibai_image_portraits';
export function readPortraitSettings(ctx: STContext | null | undefined): PortraitSettings {
  const v = ctx?.chatMetadata?.[key] as Partial<PortraitSettings> | undefined;
  return {
    mode: v?.mode === 'mvu' || v?.mode === 'manual' ? v.mode : 'auto',
    follow: v?.follow === true,
    outfit: v?.outfit !== false,
    state: v?.state === true,
    choices: Array.isArray(v?.choices)
      ? v.choices.flatMap((rule) =>
          rule &&
          typeof rule.scope === 'string' &&
          typeof rule.path === 'string' &&
          typeof rule.enabled === 'boolean'
            ? [{ scope: rule.scope, path: rule.path, enabled: rule.enabled }]
            : [],
        )
      : [],
    pins: Array.isArray(v?.pins)
      ? v.pins.flatMap((p) => {
          if (!p || typeof p.name !== 'string' || !p.name.trim()) return [];
          const fields: FieldValues = {};
          for (const f of CHAR_TAG_FIELDS) {
            const value = p.fields?.[f];
            if (typeof value === 'string' && value.trim() && !/[<>]/.test(value))
              fields[f] = value.trim().slice(0, 180);
          }
          return Object.keys(fields).length ? [{ name: p.name, fields }] : [];
        })
      : [],
  };
}
export const followsMvu = (cfg: PortraitSettings) =>
  cfg.mode === 'mvu' || (cfg.mode === 'manual' && cfg.follow);
export const portraitSession = reactive({ chatId: '', settings: readPortraitSettings(null), revision: 0 });
function refresh() {
  const ctx = getContext();
  portraitSession.chatId = ctx?.getCurrentChatId() ?? '';
  portraitSession.settings = readPortraitSettings(ctx);
  portraitSession.revision++;
}
export function savePortraitSettings(value: PortraitSettings, chatId: string) {
  const ctx = getContext();
  if (!ctx || !chatId || ctx.getCurrentChatId() !== chatId) return false;
  ctx.chatMetadata[key] = JSON.parse(JSON.stringify(value));
  ctx.saveMetadataDebounced();
  refresh();
  return true;
}
export function bindPortraitSettings() {
  const ctx = getContext();
  if (!ctx) return;
  refresh();
  const { eventSource, eventTypes } = ctx;
  eventSource.on(eventTypes.CHAT_CHANGED, refresh);
  for (const event of [
    eventTypes.MESSAGE_SWIPED,
    eventTypes.MESSAGE_DELETED,
    eventTypes.CHARACTER_MESSAGE_RENDERED,
  ]) {
    if (event)
      eventSource.on(event, () => {
        portraitSession.revision++;
      });
  }
}
