<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { charTagLib, lockedCharTagNames, CHAR_TAG_FIELD_LABELS as labels } from '@/state/charTags';
import {
  changeMvuChoices,
  NPC_SCOPE,
  selectedPortraits,
  type MvuChoice,
  type MvuProfile,
} from '@/autoTag/mvu';
import { mvuReference } from '@/autoTag/portraits';

const props = defineProps<{ profiles: MvuProfile[]; choices: MvuChoice[] }>();
const emit = defineEmits<{ change: [choices: MvuChoice[]] }>();
const npcs = computed(() => props.profiles.filter((p) => p.npc));
const scope = ref('');
const query = ref('');
const common = computed(() => scope.value === NPC_SCOPE);
const targets = computed(() =>
  common.value ? npcs.value : props.profiles.filter((p) => p.id === scope.value),
);
watch(
  targets,
  (people) => {
    if (!people.length) scope.value = npcs.value.length ? NPC_SCOPE : (props.profiles[0]?.id ?? '');
  },
  { immediate: true },
);
watch(scope, () => {
  query.value = '';
});

interface Row {
  key: string;
  group: string;
  label: string;
  value: string;
  total: number;
  checked: number;
}
const rows = computed(() => {
  const union = new Map<string, Row>();
  for (const person of targets.value) {
    for (const item of person.items) {
      let row = union.get(item.key);
      if (!row) {
        const nested = item.path.length > 1;
        row = {
          key: item.key,
          group: nested ? item.path[0] : '其他字段',
          label: nested ? item.path.slice(1).join(' › ') : item.path[0],
          value: item.value,
          total: 0,
          checked: 0,
        };
        union.set(item.key, row);
      }
      row.total++;
      if (item.enabled) row.checked++;
    }
  }
  return [...union.values()];
});
const visible = computed(() => {
  const q = query.value.trim().toLowerCase();
  return rows.value.filter((r) => !q || (r.group + ' ' + r.label).toLowerCase().includes(q));
});
const groups = computed(() => {
  const grouped = new Map<string, Row[]>();
  for (const r of visible.value) {
    const group = grouped.get(r.group) ?? [];
    group.push(r);
    grouped.set(r.group, group);
  }
  return [...grouped].map(([name, items]) => ({ name, items, count: items.filter(full).length }));
});
const full = (row: Row) => row.checked === row.total;
const mixed = (row: Row) => row.checked > 0 && !full(row);
const dirty = computed(() =>
  props.choices.some((r) => r.scope === scope.value || (common.value && r.scope.startsWith('npc:'))),
);
function set(items: Row[], enabled: boolean | null) {
  emit(
    'change',
    changeMvuChoices(
      props.choices,
      scope.value,
      items.map((i) => i.key),
      enabled,
    ),
  );
}

// 与真正交给写词模型的快照同源，保留中文标签，省略空值和未选资料。
const preview = computed(() =>
  mvuReference(selectedPortraits(targets.value), lockedCharTagNames(), charTagLib.entries).map((p) => ({
    name: p.name,
    lines: [
      ...(p.aliases.length ? [['别名', p.aliases.join('、')]] : []),
      ...Object.entries(p.fields).map(([k, v]) => [labels[k as keyof typeof labels], v]),
    ...(p.parts ?? []).map((d) => ['私密状态 / ' + d.part + ' / 外观描述', d.value]),
      ...Object.entries(p.outfit),
      ...(p.state ? [['当前状态', p.state]] : []),
      ...(p.details ?? []).map((d) => [d.field, d.value]),
    ],
  })),
);
</script>

<template>
  <div class="mvu-fields">
    <select v-model="scope" aria-label="设置 MVU 字段的对象" class="bbi-input">
      <option v-if="npcs.length" :value="NPC_SCOPE">全部 NPC · {{ npcs.length }} 人</option>
      <option v-for="p in profiles" :key="p.id" :value="p.id">
        {{ p.npc ? 'NPC' : '主角' }} · {{ p.name
        }}{{ choices.some((r) => r.scope === p.id) ? '（已单设）' : '' }}
      </option>
    </select>
    <p class="bbi-field-hint">
      {{
        common
          ? '统一修改会覆盖该项的单人选择，不影响主角。切换到单人可查看原值。'
          : '仅调整这个人物。展开分组勾选，选择随当前聊天保存。'
      }}
    </p>
    <input
      v-model="query"
      type="search"
      class="bbi-input"
      placeholder="搜索字段，如 身高、性格"
      aria-label="搜索 MVU 字段"
    />
    <div class="actions">
      <div>
        <button type="button" :disabled="!visible.length" @click="set(visible, true)">
          {{ query.trim() ? '全选结果' : '全选' }}
        </button>
        <button type="button" :disabled="!visible.length" @click="set(visible, false)">
          {{ query.trim() ? '清空结果' : '清空' }}
        </button>
      </div>
      <button type="button" :disabled="!dirty" @click="set([], null)">
        {{ common ? '重置全部 NPC' : targets[0]?.npc ? '跟随全部 NPC' : '恢复默认' }}
      </button>
    </div>
    <div v-if="groups.length" class="groups">
      <details v-for="(g, i) in groups" :key="g.name" class="group" :open="!!query.trim() || i === 0">
        <summary>
          <span>{{ g.name }}</span>
          <small>{{ g.count }}/{{ g.items.length }}{{ g.items.some(mixed) ? ' · 部分' : '' }}</small>
          <button
            type="button"
            :aria-label="g.name + (g.count === g.items.length ? '全不选' : '全选')"
            @click.stop.prevent="set(g.items, g.count !== g.items.length)"
          >
            {{ g.count === g.items.length ? '全不选' : '全选' }}
          </button>
        </summary>
        <p v-if="g.name === '私密状态'" class="bbi-field-hint parts-hint">
          勾选的外观描述按部位存入长期档案。当前状态只用于本楼写词。
        </p>
        <label v-for="r in g.items" :key="r.key" class="item">
          <input
            type="checkbox"
            class="bbi-checkbox"
            :aria-label="r.group + ' / ' + r.label"
            :checked="full(r)"
            :indeterminate="mixed(r)"
            @change="set([r], !full(r))"
          />
          <span>{{ r.label }}</span>
          <small v-if="common">{{
            mixed(r) ? r.checked + '/' + r.total + ' 人已选' : r.total + ' 人'
          }}</small>
          <small v-else class="value">{{ r.value || '空' }}</small>
        </label>
      </details>
    </div>
    <p v-else class="bbi-field-hint">没有匹配的字段</p>
    <details class="preview">
      <summary>发送预览 · {{ preview.length }} 人</summary>
      <p class="bbi-field-hint">
        这里展示写词时补充的 MVU 资料。已有完整英文档案的固定外貌不再重复发送，建档时仍读取勾选项。
      </p>
      <section v-for="(p, i) in preview" :key="i">
        <strong>{{ p.name }}</strong>
        <div v-for="([label, value], j) in p.lines" :key="j">
          <span>{{ label }}</span> {{ value }}
        </div>
      </section>
    </details>
  </div>
</template>

<style scoped>
.mvu-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 7px;
  font-size: 13px;
  overflow-wrap: anywhere;
  min-width: 0;
}
.mvu-fields .bbi-input {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
}
.mvu-fields p {
  margin: 0;
}
.parts-hint { padding: 8px 10px; }
.actions,
.actions div,
summary,
.item {
  display: flex;
  align-items: center;
  gap: 8px;
}
.actions {
  justify-content: space-between;
  flex-wrap: wrap;
}
button {
  font: inherit;
  font-size: 12px;
  color: var(--bbi-accent);
  background: var(--bbi-surface-2);
  border-radius: var(--bbi-radius-sm);
  border: 0;
  cursor: pointer;
  min-height: 32px;
  padding: 4px 8px;
}
button:disabled {
  color: var(--bbi-ink-muted);
  opacity: 0.65;
  cursor: default;
}
.groups,
.preview {
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
}
.group + .group,
.item {
  border-top: 1px solid var(--bbi-line);
}
summary,
.item {
  cursor: pointer;
  min-height: 40px;
  padding: 0 9px;
}
summary {
  font-weight: 600;
}
summary::-webkit-details-marker {
  display: none;
}
summary::before {
  content: '';
  width: 6px;
  height: 6px;
  border: solid currentColor;
  border-width: 0 1.5px 1.5px 0;
  transform: rotate(-45deg);
  margin: 0 3px 0 1px;
  flex: none;
}
details[open] > summary::before {
  transform: rotate(45deg);
}
.group[open] > summary {
  background: var(--bbi-surface-2);
}
.group[open] button {
  background: var(--bbi-surface);
}
small {
  margin-left: auto;
  color: var(--bbi-ink-muted);
  font-size: 12px;
  font-weight: 400;
}
small:not(.value),
summary button {
  flex: none;
}
.item {
  padding: 4px 10px;
  box-sizing: border-box;
}
.item input {
  flex: none;
  margin: 0;
  accent-color: var(--bbi-accent);
}
.item input:indeterminate {
  background: linear-gradient(var(--bbi-accent), var(--bbi-accent)) center / 10px 2px no-repeat;
}
.item span {
  flex: 0 1 auto;
  min-width: 4em;
}
.item .value {
  max-width: 60%;
  text-align: right;
  line-height: 1.5;
  color: var(--bbi-ink-soft);
}
.preview summary {
  color: var(--bbi-accent);
}
.preview p,
.preview section {
  padding: 0 10px 10px;
}
.preview section {
  line-height: 1.7;
}
.preview section span {
  color: var(--bbi-ink-muted);
  margin-right: 5px;
}
</style>
