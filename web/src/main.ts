import { createApp } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import App from './App.vue'
import Catalog from './Catalog.vue'
import './style.css'

const router = createRouter({
  history: createWebHistory(),
  scrollBehavior(to, from, saved) {
    if (saved) return saved
    if (to.path !== from.path) return { top: 0 }
  },
  routes: [
    { path: '/', name: 'browse', component: Catalog },
    { path: '/library/:scope(mine|favorites|subscriptions)', name: 'library', component: Catalog },
    { path: '/w/:id(\\d+)', name: 'work', component: () => import('./Details.vue') },
    { path: '/publish/:id(\\d+)?', name: 'publish', component: () => import('./Publish.vue') },
    { path: '/device', name: 'device', component: () => import('./Device.vue') },
    { path: '/admin', name: 'admin', component: () => import('./Admin.vue') },
    { path: '/admin/review/:id(\\d+)/:version(\\d+)', name: 'review', component: () => import('./Details.vue') },
    { path: '/:pathMatch(.*)*', name: 'missing', component: { render: () => null } },
  ],
})
createApp(App).use(router).mount('#app')
