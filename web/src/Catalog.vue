<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Bell, Bookmark, Boxes, Compass, Download, FolderOpen, Heart, Layers3, Plus, Route, Search, SlidersHorizontal, Star, Swords, X } from 'lucide-vue-next'
import { listing, refreshUser } from './api'
import { code, date, errorMessage, externalImage, kindLabel, number, statusLabel, type Page, type Work } from './types'
import Cover from './Cover.vue'
import Pager from './Pager.vue'

const route = useRoute()
const router = useRouter()
const library = computed(() => route.name === 'library')
const scope = computed(() => String(route.params.scope || 'all'))
const query = (key: string) => typeof route.query[key] === 'string' ? String(route.query[key]) : ''
const search = ref(query('q'))
const data = ref<Page<Work>>()
const tags = ref<string[]>([])
const error = ref('')
const kinds = [
  { key: '', label: '全部', icon: Layers3 },
  { key: 'route', label: '路线', icon: Route },
  { key: 'patrol', label: '巡游', icon: Compass },
  { key: 'combat', label: '战斗方案', icon: Swords },
]
const scopes = [
  { key: 'favorites', label: '我的收藏', icon: Bookmark },
  { key: 'subscriptions', label: '我的订阅', icon: Bell },
  { key: 'mine', label: '我的作品', icon: FolderOpen },
]
const filtered = computed(() => !!(query('q') || query('type') || query('tag')))
const emptyMessage = computed(() => {
  if (filtered.value) return '没有匹配的作品'
  if (scope.value === 'favorites') return '还没有收藏作品'
  if (scope.value === 'subscriptions') return '还没有订阅作品'
  if (scope.value === 'mine') return '分享你的第一份作品'
  return '还没有公开作品'
})
const reload = ref(0)
document.title = library.value ? '我的工坊 · OK-AP' : 'OK-AP 创意工坊'
watch([() => route.fullPath, reload], async ([,refresh], previous, onCleanup) => {
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  search.value = query('q')
  error.value = ''
  if (route.fullPath !== previous?.[0]) data.value = undefined
  const params = new URLSearchParams({ scope: scope.value, limit: '24' })
  for (const key of ['q','type','tag','sort','page']) if (query(key)) params.set(key, query(key))
  try {
    const page = await listing(params, controller.signal, refresh !== 0 && refresh !== previous?.[1])
    if (!controller.signal.aborted) { data.value = page; tags.value = page.tags }
  } catch (e) { if (!controller.signal.aborted) { error.value = errorMessage(e); void refreshUser() } }
}, { immediate: true })
watch(data, (page, _, cleanup) => {
  if (scope.value !== 'mine' || !page?.items.some(work => work.status === 'pending')) return
  const timer = setInterval(() => { if (!document.hidden) reload.value++ }, 15000)
  cleanup(() => clearInterval(timer))
})
function change(key: string, value: string) {
  router.push({ query: { ...route.query, page: undefined, [key]: value || undefined } })
}
async function find() {
  const value = search.value.trim()
  const match = /^AP-(\d+)$/i.exec(value)
  if (match) await router.push('/w/' + Number(match[1]))
  else change('q', value)
}
</script>
<template>
  <section v-if="library" class="page-title">
    <h1>我的工坊</h1>
    <nav class="tabs" aria-label="我的工坊">
      <RouterLink v-for="item in scopes" :key="item.key" :to="'/library/' + item.key" :class="{ active: scope === item.key }">
        <component :is="item.icon"/>{{ item.label }}
      </RouterLink>
    </nav>
  </section>
  <section :class="library ? 'library-search' : 'hero'">
    <template v-if="!library">
      <h1>创意工坊</h1>
      <p>探索《蓝色星原：旅谣》<span>玩家分享的路线、巡游与战斗方案</span></p>
    </template>
    <form class="search" role="search" @submit.prevent="find">
      <Search/><input v-model="search" aria-label="搜索作品" type="search" maxlength="100" placeholder="搜索作品、作者或分享码">
      <button class="primary">搜索</button>
    </form>
  </section>
  <div class="tools">
    <div class="segmented" aria-label="作品类型">
      <button v-for="item in kinds" :key="item.key" :aria-pressed="query('type') === item.key"
        @click="change('type', item.key)"><component :is="item.icon"/>{{ item.label }}</button>
    </div>
    <div class="actions">
      <label class="inline select-filter" v-if="tags.length || query('tag')"><SlidersHorizontal/>
        <select aria-label="按标签筛选" :value="query('tag')" @change="change('tag', ($event.target as HTMLSelectElement).value)">
          <option value="">全部标签</option><option v-if="query('tag') && !tags.includes(query('tag'))">{{ query('tag') }}</option>
          <option v-for="tag in tags" :key="tag">{{ tag }}</option>
        </select>
      </label>
      <select aria-label="作品排序" :value="query('sort') || 'updated'" @change="change('sort', ($event.target as HTMLSelectElement).value)">
        <option value="updated">最近更新</option><option value="downloads">下载最多</option><option value="likes">点赞最多</option><option value="rating">评分最高</option>
      </select>
    </div>
  </div>
  <div v-if="filtered" class="actions filters">
    <button class="chip" v-if="query('q')" @click="change('q','')">{{ query('q') }}<X/></button>
    <button class="chip" v-if="query('tag')" @click="change('tag','')"># {{ query('tag') }}<X/></button>
    <span v-if="data" class="muted">{{ data.total }} 个结果</span>
    <RouterLink :to="route.path">清除筛选</RouterLink>
  </div>
  <section v-if="error" class="empty"><p role="alert">{{ error }}</p><button @click="reload++">重新加载</button></section>
  <p v-else-if="!data" class="loading">正在加载作品…</p>
  <template v-else>
    <section v-if="!data.items.length" class="empty catalog-empty">
      <Boxes/><h2>{{ emptyMessage }}</h2>
      <template v-if="filtered"><p>试试其他关键词，或调整作品类型和标签。</p></template>
      <RouterLink v-else-if="library && scope !== 'mine'" class="btn" to="/">浏览工坊</RouterLink>
      <template v-else><p>从 OK-AP 导出路线、巡游或战斗方案，提交审核后即可在这里分享。</p><RouterLink to="/publish" class="btn primary"><Plus/>发布作品</RouterLink></template>
    </section>
    <section v-else class="catalog-grid" aria-label="作品列表">
      <article class="work-card" v-for="work in data.items" :key="work.id">
        <RouterLink :to="'/w/' + work.id">
          <Cover :type="work.type" :src="work.cover_url" :published="work.status==='published'">
            <span class="kind"><Route v-if="work.type === 'route'"/><Compass v-else-if="work.type === 'patrol'"/><Swords v-else/>{{ kindLabel[work.type] }}</span>
            <span v-if="work.status !== 'published'" class="status cover-status">{{ statusLabel(work.status) }}</span>
          </Cover>
          <div class="card-body">
            <h2 :title="work.name">{{ work.name }}</h2>
            <div class="byline"><img v-if="externalImage(work.avatar_url)" :src="externalImage(work.avatar_url)" loading="lazy" alt="">{{ work.author }}<span>·</span><time>{{ date(work.updated_at) }}</time></div>
            <p v-if="scope === 'mine' && work.status === 'rejected'" class="card-summary card-reason">退回原因　{{ work.reason }}</p>
            <p v-else class="card-summary">{{ work.description || work.manifest?.route?.area_name || work.manifest?.requires?.characters?.join('、') || code(work.id) }}</p>
            <div class="stats">
              <span title="下载"><Download/>{{ number(work.downloads) }}</span>
              <span title="点赞"><Heart :class="{ filled: work.liked }"/>{{ number(work.likes) }}</span>
              <span title="评分"><Star/>{{ work.ratings ? Number(work.rating).toFixed(1) : '—' }}</span>
              <span class="version">v{{ work.version }}</span>
            </div>
          </div>
        </RouterLink>
      </article>
    </section>
    <Pager :page="data.page" :total="data.total" :limit="data.limit" @change="change('page', String($event))"/>
  </template>
</template>
