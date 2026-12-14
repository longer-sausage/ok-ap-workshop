<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Check, Download, Github, LogOut, Menu, Plus, ShieldCheck, X } from 'lucide-vue-next'
import { ask, authError, authReady, loginLink, notice, post, question, refreshUser, setViewer, showError, user } from './api'
import { externalImage, type User } from './types'

const route = useRoute()
const router = useRouter()
const menu = ref(false)
const rejection = computed(() => user.value?.rejection)
const markingRead = ref(false)
async function markRead(id: number) {
  markingRead.value = true
  try {
    const viewer = await post<User>('/me/rejections/' + id + '/read')
    if (user.value?.id === viewer.id && rejection.value?.id === id) setViewer(viewer)
  } catch (e) { showError(e) }
  finally { markingRead.value = false }
}
const modal = ref<HTMLDialogElement>()
const answer = ref('')
const login = computed(() => loginLink(route.fullPath))
const protectedPage = computed(() => ['admin','review','publish','library'].includes(String(route.name)))
const adminPage = computed(() => ['admin','review'].includes(String(route.name)))
const embeddedViewer = computed(() => ['browse','library','work'].includes(String(route.name)))
watch(() => route.name, name => {
  if (name && !embeddedViewer.value && !authReady.value) void refreshUser()
}, { immediate:true })
watch(() => route.fullPath, () => { menu.value = false; question.value?.finish(null) })
watch(question, async value => {
  answer.value = ''
  await nextTick()
  if (value && !modal.value?.open) modal.value?.showModal()
  if (!value) modal.value?.close()
})
async function logout() {
  if (await ask({ title: '退出登录', note: '退出当前浏览器中的工坊账号。', action: '退出' }) === null) return
  try {
    await post('/auth/logout')
    user.value = null
    if (protectedPage.value) await router.replace('/')
    else location.reload()
  } catch (e) { showError(e) }
}
</script>

<template>
  <header class="masthead">
    <div class="wrap topbar">
      <RouterLink class="brand" to="/"><img src="/mascot.webp" alt="">OK-AP</RouterLink>
      <nav class="navlinks" :class="{ expanded: menu }" aria-label="主导航">
        <RouterLink to="/" :class="{ active: route.name === 'browse' || route.name === 'work' }">创意工坊</RouterLink>
        <RouterLink to="/library/favorites" :class="{ active: route.name === 'library' }">我的工坊</RouterLink>
        <RouterLink v-if="user?.admin" to="/admin" :class="{ active: adminPage }"><ShieldCheck/>管理后台</RouterLink>
        <a href="https://github.com/longer-sausage/ok-ap/releases" target="_blank" rel="noopener"><Download/>客户端</a>
        <button v-if="user" class="plain mobile" @click="logout"><LogOut/>退出登录</button>
      </nav>
      <div class="actions head-actions">
        <RouterLink class="btn primary" to="/publish"><Plus/>发布作品</RouterLink>
        <template v-if="user">
          <RouterLink class="account" to="/library/mine"><img v-if="externalImage(user.avatar_url)" :src="externalImage(user.avatar_url)" alt=""><span>{{ user.login }}</span></RouterLink>
          <button class="plain icon desktop" aria-label="退出登录" title="退出登录" @click="logout"><LogOut/></button>
        </template>
        <a v-else class="btn login" :href="login"><Github/><span>GitHub 登录</span></a>
        <button class="icon mobile" aria-label="主导航" :aria-expanded="menu" @click="menu = !menu"><X v-if="menu"/><Menu v-else/></button>
      </div>
    </div>
  </header>
  <main class="wrap">
    <section v-if="rejection" class="alert error split rejection-notice" role="status">
      <div>
        <strong>《{{ rejection.name }}》v{{ rejection.version }} 已退回</strong>
        <p class="pre">{{ rejection.reason }}</p>
      </div>
      <div class="actions">
        <RouterLink :to="{ path: '/w/' + rejection.work_id, query: { v: rejection.id } }">查看版本</RouterLink>
        <button :disabled="markingRead" @click="markRead(rejection.id)">标记已读</button>
      </div>
    </section>
    <p v-if="authError" class="alert error">账号信息读取失败。{{ authError }} <button class="text" @click="refreshUser">重试</button></p>
    <p v-if="!authReady && !embeddedViewer" class="loading">正在连接工坊…</p>
    <section v-else-if="route.name === 'missing'" class="empty"><h1>找不到此页面</h1><RouterLink class="btn" to="/">回到工坊</RouterLink></section>
    <section v-else-if="protectedPage && authReady && !user" class="empty"><Github/><h1>登录工坊</h1>
      <p>使用 GitHub 账号管理作品、收藏和订阅。</p><a class="btn primary" :href="login">使用 GitHub 登录</a>
    </section>
    <section v-else-if="adminPage && !user?.admin" class="empty"><ShieldCheck/><h1>此页面仅限管理员访问</h1><RouterLink class="btn" to="/">回到工坊</RouterLink></section>
    <RouterView v-else :key="route.path"/>
  </main>
  <footer class="wrap footer"><span>OK-AP 创意工坊</span><a href="https://github.com/longer-sausage/ok-ap" target="_blank" rel="noopener"><Github/>项目主页</a></footer>
  <div v-if="notice" class="toast" role="status" @click="notice = ''">{{ notice }}</div>
  <dialog ref="modal" aria-labelledby="confirm-title" @cancel.prevent="question?.finish(null)">
    <form v-if="question" class="stack" @submit.prevent="question.finish(answer.trim())">
      <h2 id="confirm-title">{{ question.title }}</h2>
      <p class="muted pre">{{ question.note }}</p>
      <label v-if="question.reason">{{ question.reason }}
        <textarea v-model="answer" rows="4" maxlength="1000" :required="!question.optional"/>
      </label>
      <div class="actions end">
        <button type="button" autofocus @click="question.finish(null)">取消</button>
        <button :class="question.danger ? 'danger' : 'primary'" :disabled="!!question.reason && !question.optional && !answer.trim()"><Check/>{{ question.action }}</button>
      </div>
    </form>
  </dialog>
</template>
