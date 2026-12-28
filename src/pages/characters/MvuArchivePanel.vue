<script setup lang="ts">
import { computed } from 'vue';
import type { ArchivedPerson } from '@/autoTag/mvuArchive';
import { CHAR_TAG_FIELDS, CHAR_TAG_FIELD_LABELS as labels } from '@/state/charTags';
import { syncPortraits, syncing } from '@/state/mvuSync';
const props = defineProps<{ person: ArchivedPerson; floor: number }>();
const fields = computed(() => CHAR_TAG_FIELDS.filter((f) => props.person.fields[f]));
</script>

<template>
  <section class="archive">
    <strong>MVU 长期外貌 · 第 {{ floor }} 楼</strong>
    <dl>
      <template v-for="f in fields" :key="f">
        <dt>{{ labels[f] }}</dt>
        <dd>
          {{ person.fields[f] }}<small v-if="person.tags[f]">{{ person.tags[f] }}</small>
        </dd>
      </template>
    </dl>
    <details v-if="person.parts.length">
      <summary>分部位外观描述 · {{ person.parts.length }} 项</summary>
      <dl>
        <template v-for="part in person.parts" :key="part.part">
          <dt>{{ part.part }}</dt>
          <dd>
            {{ part.value }}<small v-if="part.tag">{{ part.tag }}</small>
          </dd>
        </template>
      </dl>
    </details>
    <button type="button" class="bbi-btn bbi-btn-sm" :disabled="syncing" @click="syncPortraits(person.name)">
      {{ syncing ? '同步中…' : 'AI 重新生成此角色档案' }}
    </button>
    <p class="bbi-field-hint">
      仅译写此人已勾选的固定外貌，调用一次写词模型，不生图。当前状态不会存入长期档案。
    </p>
  </section>
</template>

<style scoped>
.archive {
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  font-size: 13px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  padding: 12px;
  overflow-wrap: anywhere;
}
strong,
summary {
  color: var(--bbi-accent);
}
summary {
  cursor: pointer;
  padding: 6px 0;
}
dl {
  display: grid;
  grid-template-columns: 5em 1fr;
  gap: 6px 9px;
}
dd,
dl,
p {
  margin: 0;
}
dt,
small {
  color: var(--bbi-ink-muted);
}
small {
  display: block;
  font-size: 12px;
}
</style>
