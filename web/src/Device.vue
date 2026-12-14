<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { CheckCircle2, Github, MonitorCheck } from 'lucide-vue-next'
import { loginLink, post, user } from './api'
import { errorMessage } from './types'
const route = useRoute()
document.title = '授权客户端 · OK-AP 工坊'
const deviceCode = ref(String(route.query.code ?? '').trim().toUpperCase().slice(0, 32))
const checked = ref(false)
const done = ref(false)
const busy = ref(false)
const error = ref('')
const login = computed(() => loginLink('/device?code=' + encodeURIComponent(deviceCode.value)))
async function approve() {
  if (!user.value || !checked.value || !deviceCode.value.trim() || busy.value) return
  busy.value = true
  try {
    await post('/auth/device/approve', { user_code: deviceCode.value.trim().toUpperCase() })
    done.value = true
  } catch (e) { error.value = errorMessage(e) }
  finally { busy.value = false }
}
</script>
<template>
  <section v-if="done" class="panel narrow empty"><CheckCircle2/><h1>设备已授权</h1><p>返回 OK-AP 客户端完成登录。可以关闭此页。</p></section>
  <form v-else class="panel narrow stack" @submit.prevent="approve">
    <MonitorCheck class="large-icon"/><h1>登录 OK-AP 客户端</h1>
    <p>请核对你刚刚在本机发起登录时显示的验证码。其他人发来的验证码可能会将你的账号登录到对方设备。</p>
    <label>客户端验证码<input class="device-code" v-model="deviceCode" @input="checked = false" maxlength="12" autocomplete="off" :disabled="busy" required></label>
    <a v-if="!user" class="btn primary" :href="login"><Github/>先使用 GitHub 登录</a>
    <template v-else>
      <label class="check"><input type="checkbox" v-model="checked" :disabled="busy">验证码一致，允许此设备使用我的工坊账号 {{ user.login }}。</label>
      <p v-if="error" role="alert" class="alert error">{{ error }}</p>
      <button class="primary" :disabled="busy || !checked || !deviceCode.trim()">确认授权</button>
    </template>
    <RouterLink class="center" to="/">取消并返回工坊</RouterLink>
  </form>
</template>
