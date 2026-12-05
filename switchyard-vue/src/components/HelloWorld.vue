<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ArrowRight, TopRight, Close, ArrowDown, Monitor, Cpu, Lock } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { useAuthStore } from '@/stores/auth'
import config from '@/config'
import HomeDiagram from './home/HomeDiagram.vue'
import { moduleFeatures } from './home/moduleFeatures'

const router = useRouter()
const { t, locale } = useI18n({ useScope: 'global' })
const authStore = useAuthStore()
const appVersion = ref('')
const menuOpen = ref(false)
const versionController = new AbortController()
const technologyGroups = [
    { key: 'frontend', icon: Monitor, items: ['framework', 'build', 'ui', 'router', 'http'] },
    { key: 'backend', icon: Cpu, items: ['framework', 'language', 'database', 'access', 'solver'] },
    { key: 'security', icon: Lock, items: ['password', 'auth', 'https'] },
] as const
const sourceUrl = 'https://github.com/lzw37/switchyard'
const mirrorUrl = 'https://gitee.com/lzw37/switchyard'
const licenseUrl = `${sourceUrl}/blob/master/LICENSE`
const docsUrl = computed(() => `${sourceUrl}/blob/master/docs/${locale.value === 'zh' ? 'zh-CN' : 'en'}/README.md`)
const userDisplayName = computed(() => authStore.displayName?.trim() || authStore.username.trim() || t('common.userMenu.guest'))
const userDisplayRole = computed(() => {
    const role = authStore.role.trim()
    if (!role || role.toLowerCase() === 'user') return t('createUser.roles.user')
    if (role.toLowerCase() === 'admin') return t('createUser.roles.admin')
    return role
})

function toggleLocale() {
    locale.value = locale.value === 'en' ? 'zh' : 'en'
    localStorage.setItem('locale', locale.value)
}

function scrollToSection(event: MouseEvent, id: string) {
    // Preserve native link behavior for modifier clicks and new tabs.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
    const target = document.getElementById(id)
    if (!target) return
    event.preventDefault()
    menuOpen.value = false
    target.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
    target.focus({ preventScroll: true })
    window.history.replaceState(window.history.state, '', `#${id}`)
}

function handleUserMenuCommand(command: string) {
    if (command === 'userinfo' || command === 'usermanagement') {
        router.push(`/${command}`)
    } else if (command === 'logout') {
        authStore.clearAuth()
        ElMessage.success(t('common.userMenu.loggedOut'))
        router.replace('/login')
    }
}

watch(() => router.currentRoute.value.fullPath, () => { menuOpen.value = false })
onMounted(async () => {
    try {
        const response = await fetch(new URL('/api/System/version', config.serverurl), { signal: versionController.signal })
        if (!response.ok) return
        const data = await response.json()
        if (typeof data?.version === 'string') appVersion.value = data.version.trim()
    } catch {
        // Version information is optional; the landing page also works offline.
    }
})
onUnmounted(() => versionController.abort())
</script>

<template>
    <div class="homepage" :lang="locale">
        <a class="skip-link" href="#main-content" @click="scrollToSection($event, 'main-content')">{{ t('homepage.nav.skip') }}</a>
        <header class="site-header">
            <nav class="page-width navigation" :aria-label="t('homepage.nav.label')" @keydown.esc="menuOpen = false">
                <a class="wordmark" href="#home" aria-label="SwitchYard" @click="scrollToSection($event, 'home')">SwitchYard<span class="wordmark-dot">.</span></a>
                <div class="nav-actions">
                    <div id="home-navigation" class="nav-links" :class="{ 'is-open': menuOpen }">
                        <a href="#features" @click="scrollToSection($event, 'features')">{{ t('homepage.nav.tools') }}</a>
                        <a href="#about" @click="scrollToSection($event, 'about')">{{ t('homepage.nav.about') }}</a>
                        <a :href="sourceUrl" target="_blank" rel="noopener noreferrer">{{ t('homepage.nav.source') }}</a>
                    </div>
                    <button type="button" class="language-button" @click="toggleLocale"
                        :aria-label="locale === 'zh' ? t('home.lang.switchToEn') : t('home.lang.switchToZh')">
                        {{ locale === 'zh' ? 'EN' : '中文' }}
                    </button>
                    <el-dropdown v-if="authStore.isAuthenticated" class="account-menu" trigger="click" @command="handleUserMenuCommand">
                        <button class="account-button" type="button">
                            <span class="account-name">{{ userDisplayName }}</span><ArrowDown aria-hidden="true" />
                        </button>
                        <template #dropdown>
                            <el-dropdown-menu>
                                <el-dropdown-item disabled>{{ userDisplayRole }}</el-dropdown-item>
                                <el-dropdown-item command="userinfo">{{ t('userInfo.title') }}</el-dropdown-item>
                                <el-dropdown-item v-if="authStore.isAdmin" command="usermanagement">{{ t('common.userMenu.userManagement') }}</el-dropdown-item>
                                <el-dropdown-item divided command="logout">{{ t('common.userMenu.logout') }}</el-dropdown-item>
                            </el-dropdown-menu>
                        </template>
                    </el-dropdown>
                    <RouterLink v-else to="/login" class="button button-dark sign-in">{{ t('homepage.nav.login') }}<TopRight aria-hidden="true" /></RouterLink>
                    <button type="button" class="menu-button" :aria-label="t('homepage.nav.menu')" :aria-expanded="menuOpen"
                        aria-controls="home-navigation" @click="menuOpen = !menuOpen">
                        <Close v-if="menuOpen" aria-hidden="true" />
                        <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
                    </button>
                </div>
            </nav>
        </header>

        <main id="main-content" tabindex="-1">
            <section id="home" class="hero page-width" tabindex="-1" aria-labelledby="hero-title">
                <div class="hero-copy">
                    <div class="hero-heading-meta">
                        <p class="eyebrow">{{ t('homepage.hero.eyebrow') }}</p>
                        <p v-if="appVersion" class="hero-version" role="status">{{ t('frontend.version', { version: appVersion }) }}</p>
                    </div>
                    <h1 id="hero-title">{{ t('homepage.hero.title') }}</h1>
                    <p class="hero-description">{{ t('homepage.hero.description') }}</p>
                    <div class="hero-module-links">
                        <div v-for="(_, module) in moduleFeatures" :key="module" class="hero-module">
                            <RouterLink :to="{ name: `${module}-preview` }" class="text-link module-overview">
                                {{ t(`homepage.tools.${module}.overview`) }}
                            </RouterLink>
                            <RouterLink :to="{ name: module }" class="button">
                                <span>{{ t(`home.features.modules.${module}.title`) }}</span><ArrowRight aria-hidden="true" />
                            </RouterLink>
                        </div>
                    </div>
                    <a class="text-link hero-tech-link" href="#about" @click="scrollToSection($event, 'about')">{{ t('homepage.hero.secondary') }}<TopRight aria-hidden="true" /></a>
                </div>
            </section>

            <section id="features" class="tools-section page-width section-space" tabindex="-1" aria-labelledby="tools-title">
                <div class="section-heading">
                    <p class="eyebrow">{{ t('homepage.tools.eyebrow') }}</p>
                    <h2 id="tools-title">{{ t('homepage.tools.title') }}</h2>
                    <p class="section-description">{{ t('homepage.tools.description') }}</p>
                </div>
                <div class="tools-grid">
                    <article v-for="(items, module, index) in moduleFeatures" :key="module" class="tool-card" :aria-labelledby="`tool-${module}`">
                        <RouterLink :to="{ name: `${module}-preview` }" class="tool-visual" :class="`visual-${module}`" :aria-label="t(`homepage.tools.${module}.overview`)">
                            <div class="visual-label"><span>0{{ index + 1 }} / {{ t(`homepage.tools.${module}.label`) }}</span><TopRight aria-hidden="true" /></div>
                            <HomeDiagram :kind="module" />
                        </RouterLink>
                        <div class="tool-heading"><h3 :id="`tool-${module}`">{{ t(`home.features.modules.${module}.title`) }}</h3><span v-if="module === 'capacity'" class="preview-badge">{{ t('homepage.tools.preview') }}</span></div>
                        <p class="tool-description">{{ t(`homepage.tools.${module}.description`) }}</p>
                        <details class="tool-details" open>
                            <summary>{{ t('homepage.tools.details') }}<span aria-hidden="true">+</span></summary>
                            <ul>
                                <li v-for="item in items" :key="item"><h4>{{ t(`home.features.modules.${module}.items.${item}.title`) }}</h4><p>{{ t(`home.features.modules.${module}.items.${item}.description`) }}</p></li>
                            </ul>
                            <p v-if="module === 'capacity'" class="preview-note">{{ t('home.features.modules.capacity.preview') }}</p>
                        </details>
                        <RouterLink :to="{ name: module }" class="text-link tool-link">{{ t(`homepage.tools.${module}.link`) }}<ArrowRight aria-hidden="true" /></RouterLink>
                    </article>
                </div>
            </section>

            <section id="about" class="about-section page-width section-space" tabindex="-1" aria-labelledby="about-title">
                <div class="section-heading">
                    <p class="eyebrow">{{ t('homepage.about.eyebrow') }}</p>
                    <h2 id="about-title">{{ t('homepage.about.title') }}</h2>
                    <p class="section-description about-description">{{ t('homepage.about.description') }}</p>
                </div>
                <div class="technology-grid">
                    <article v-for="group in technologyGroups" :key="group.key" class="technology-card">
                        <component :is="group.icon" class="technology-icon" aria-hidden="true" />
                        <h3>{{ t(`homepage.about.${group.key}.title`) }}</h3>
                        <dl class="technology-list">
                            <div v-for="item in group.items" :key="item"><dt>{{ t(`homepage.about.${group.key}.items.${item}.label`) }}</dt><dd>{{ t(`homepage.about.${group.key}.items.${item}.value`) }}</dd></div>
                        </dl>
                    </article>
                </div>
                <div id="tech" class="tech-row" tabindex="-1">
                    <div><h3>{{ t('homepage.tech.title') }}</h3><p>{{ t('homepage.tech.description') }}</p></div>
                    <a :href="docsUrl" target="_blank" rel="noopener noreferrer" class="text-link">{{ t('homepage.tech.link') }}<TopRight aria-hidden="true" /></a>
                </div>
            </section>

            <section id="source-code" class="source-section page-width section-space" tabindex="-1" aria-labelledby="source-title">
                <div class="section-heading">
                    <p class="eyebrow">{{ t('homepage.source.eyebrow') }}</p>
                    <h2 id="source-title">{{ t('homepage.source.title') }}</h2>
                    <p class="section-description">{{ t('homepage.source.description') }}</p>
                </div>
                <div class="source-grid">
                    <article class="source-card" aria-labelledby="repositories-title">
                        <h3 id="repositories-title">{{ t('homepage.source.repositories.title') }}</h3>
                        <p class="source-description">{{ t('homepage.source.repositories.description') }}</p>
                        <div class="repository-links">
                            <a :href="sourceUrl" target="_blank" rel="noopener noreferrer"><span>GitHub<span class="repository-name">lzw37 / switchyard</span></span><TopRight aria-hidden="true" /></a>
                            <a :href="mirrorUrl" target="_blank" rel="noopener noreferrer"><span>Gitee<span class="repository-name">lzw37 / switchyard</span></span><TopRight aria-hidden="true" /></a>
                        </div>
                    </article>
                    <article class="source-card" aria-labelledby="license-title">
                        <h3 id="license-title">{{ t('homepage.source.license.title') }}</h3>
                        <dl class="license-terms">
                            <div v-for="term in ['permissions', 'notice', 'warranty']" :key="term">
                                <dt>{{ t(`homepage.source.license.${term}.label`) }}</dt>
                                <dd>{{ t(`homepage.source.license.${term}.description`) }}</dd>
                            </div>
                        </dl>
                        <a :href="licenseUrl" target="_blank" rel="noopener noreferrer" class="text-link">{{ t('homepage.source.license.link') }}<TopRight aria-hidden="true" /></a>
                    </article>
                </div>
            </section>

            <section id="maintenance" class="maintenance-section" aria-labelledby="maintenance-title">
                <div class="page-width">
                    <dl class="project-maintainers">
                        <div><dt id="maintenance-title">{{ t('homepage.maintainers.teamLabel') }}</dt><dd>{{ t('home.contact.maintainer.organization') }}<span>{{ t('homepage.maintainers.team') }}</span></dd></div>
                        <div><dt>{{ t('homepage.maintainers.peopleLabel') }}</dt><dd>{{ t('home.contact.maintainer.authors') }}</dd></div>
                    </dl>
                </div>
            </section>
        </main>

        <footer id="contact" class="site-footer page-width" tabindex="-1">
            <div class="footer-grid">
                <div class="footer-brand"><a class="wordmark" href="#home" @click="scrollToSection($event, 'home')">SwitchYard<span class="wordmark-dot">.</span></a><p>{{ t('home.footer.tagline') }}</p><p class="footer-tagline">{{ t('homepage.footer.tagline') }}</p></div>
                <div class="footer-column"><h3>{{ t('homepage.footer.tools') }}</h3><RouterLink v-for="(_, module) in moduleFeatures" :key="module" :to="{ name: module }">{{ t(`home.features.modules.${module}.title`) }}</RouterLink></div>
                <div class="footer-column"><h3>{{ t('homepage.footer.project') }}</h3><a :href="sourceUrl" target="_blank" rel="noopener noreferrer">GitHub<TopRight aria-hidden="true" /></a><a :href="mirrorUrl" target="_blank" rel="noopener noreferrer">Gitee<TopRight aria-hidden="true" /></a><a :href="docsUrl" target="_blank" rel="noopener noreferrer">{{ t('homepage.footer.docs') }}<TopRight aria-hidden="true" /></a></div>
                <div class="footer-column footer-team"><h3>{{ t('homepage.footer.team') }}</h3><p>{{ t('home.contact.maintainer.organization') }}</p><p>{{ t('home.contact.maintainer.authors') }}</p></div>
            </div>
            <div class="footer-bottom"><span>© {{ new Date().getFullYear() }} SwitchYard</span><span v-if="appVersion">{{ t('frontend.version', { version: appVersion }) }}</span><a :href="licenseUrl" target="_blank" rel="noopener noreferrer">{{ t('homepage.footer.license') }}</a></div>
        </footer>
    </div>
</template>

<style scoped src="./home/homepage.css"></style>
