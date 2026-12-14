<script setup lang="ts">
import { ChevronLeft, ChevronRight } from 'lucide-vue-next'
defineProps<{ page: number; total: number; limit: number }>()
defineEmits<{ change: [page: number] }>()
</script>
<template>
  <nav class="pager" aria-label="翻页" v-if="total > limit">
    <button :disabled="page <= 1" @click="$emit('change', page - 1)"><ChevronLeft />上一页</button>
    <span>{{ page }} / {{ Math.ceil(total / limit) }}</span>
    <button :disabled="page * limit >= total" @click="$emit('change', page + 1)">下一页<ChevronRight /></button>
  </nav>
</template>
