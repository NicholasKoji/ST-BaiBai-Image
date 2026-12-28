import { computed, ref } from 'vue';
import { requestCompletion, requestViaMainApi, type ChatMsg } from '@/api/client';
import { latestMvuFloor, mvuProfiles, readMvuSnapshot, selectedPortraits } from '@/autoTag/mvu';
import { parseObject } from '@/autoTag/protocol';
import {
  ARCHIVE_KEY,
  applyTranslations,
  buildArchive,
  previousArchive,
  translationInstruction,
  translationTasks,
  type MvuArchive,
} from '@/autoTag/mvuArchive';
import { getContext, type STContext } from '@/st/context';
import { charTagLib, lockedCharTagNames } from './charTags';
import { followsMvu, portraitSession, readPortraitSettings } from './portraitSettings';
import { getTagGenChannel } from './settings';

function resolve(ctx: STContext | null) {
  const config = readPortraitSettings(ctx);
  const floor = ctx && followsMvu(config) ? latestMvuFloor(ctx) : -1;
  const message = ctx?.chat[floor];
  const snapshot = ctx && message ? readMvuSnapshot(ctx, floor) : null;
  const profiles = mvuProfiles(snapshot, config);
  const people = selectedPortraits(profiles);
  const archive = buildArchive(
    people,
    config,
    lockedCharTagNames(),
    message?.swipe_id ?? 0,
    ctx ? previousArchive(ctx.chat, floor) : undefined,
  );
  return { floor, profiles, people, archive };
}

export const latestPortraits = computed(() => {
  void portraitSession.revision;
  void charTagLib.entries;
  return resolve(getContext());
});
export const syncing = ref(false);

export async function saveArchive(ctx: STContext, floor: number, archive: MvuArchive) {
  const message = ctx.chat[floor];
  if (!message || (message.swipe_id ?? 0) !== archive.swipe) throw new Error('当前回复已切换，未保存档案');
  const old = message.extra;
  const updated = { ...old, [ARCHIVE_KEY]: archive };
  message.extra = updated;
  try {
    await ctx.saveChat();
  } catch (e) {
    if (message.extra === updated) message.extra = old;
    throw e;
  }
  portraitSession.revision++;
}

// 批量同步纯本地运行。用户主动要求重新译写时只向配置的写词渠道发送该人的固定字段。
export async function syncPortraits(regenerate?: string) {
  if (syncing.value) return;
  const ctx = getContext();
  const chatId = ctx?.getCurrentChatId();
  if (!ctx || !chatId || chatId !== portraitSession.chatId) return;
  const { floor, archive } = resolve(ctx);
  const message = ctx.chat[floor];
  if (!message || !archive.people.length)
    return toastr.info('没有可同步的固定外貌，请先勾选字段。', '柏宝绘');
  syncing.value = true;
  try {
    let result = '已同步 ' + archive.people.length + ' 人的长期外貌';
    if (regenerate) {
      const tasks = translationTasks(archive, regenerate);
      if (!tasks.length) return toastr.info('该角色没有需要 AI 译写的固定外貌。', '柏宝绘');
      const initial = JSON.stringify(archive);
      const messages: ChatMsg[] = [{ role: 'user', content: translationInstruction(tasks, true) }];
      const channel = getTagGenChannel();
      const opts = { source: 'MVU 档案译写' };
      const raw = channel
        ? await requestCompletion(channel, messages, opts)
        : await requestViaMainApi(messages, opts);
      const live = getContext();
      if (
        live?.getCurrentChatId() !== chatId ||
        live.chat[floor] !== message ||
        latestMvuFloor(live) !== floor ||
        JSON.stringify(resolve(live).archive) !== initial
      ) {
        return toastr.warning('聊天、回复或外貌资料已变化，未覆盖档案。', '柏宝绘');
      }
      const count = applyTranslations(tasks, parseObject(raw).mvuTags);
      if (!count) return toastr.warning('未收到有效译词，保留原档案。', '柏宝绘');
      result = regenerate + ' · 已译写 ' + count + '/' + tasks.length + ' 个字段，其余保留原值';
    }
    await saveArchive(ctx, floor, archive);
    toastr.success(result, '柏宝绘');
  } catch (e) {
    toastr.error(e instanceof Error ? e.message : '同步失败，未保存档案', '柏宝绘');
  } finally {
    syncing.value = false;
  }
}
