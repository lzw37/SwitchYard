<script setup lang="ts">
import { ArrowRight } from '@element-plus/icons-vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'

defineProps<{
    moduleKey: 'hump' | 'capacity' | 'sketchlayout'
    sections: string[]
}>()
const { t, locale } = useI18n({ useScope: 'global' })

function toggleLocale() {
    locale.value = locale.value === 'zh' ? 'en' : 'zh'
    localStorage.setItem('locale', locale.value)
}
</script>

<template>
    <div class="module-preview" :lang="locale">
        <a class="skip-link" :href="`#${moduleKey}-content`">{{ t('homepage.nav.skip') }}</a>
        <header class="preview-header">
            <nav class="container header-content" :aria-label="t(`homepage.tools.${moduleKey}.overview`)">
                <RouterLink to="/" class="brand" :aria-label="`SwitchYard · ${t('moduleGuide.nav.home')}`">
                    SwitchYard<span class="brand-dot">.</span>
                </RouterLink>
                <div class="header-actions">
                    <div class="section-links">
                        <a v-for="section in sections" :key="section" :href="`#${moduleKey}-${section}`">
                            {{ t(`moduleGuide.nav.${section}`) }}
                        </a>
                    </div>
                    <RouterLink to="/" class="home-link">{{ t('moduleGuide.nav.home') }}</RouterLink>
                    <button type="button" class="lang-toggle" @click="toggleLocale"
                        :aria-label="locale === 'zh' ? t('home.lang.switchToEn') : t('home.lang.switchToZh')">
                        {{ locale === 'zh' ? 'EN' : '中文' }}
                    </button>
                </div>
            </nav>
        </header>
        <main :id="`${moduleKey}-content`" tabindex="-1"><slot /></main>
        <footer class="preview-footer">
            <div class="container footer-content">
                <p>{{ t('moduleGuide.footer') }}</p>
                <RouterLink to="/">{{ t('moduleGuide.nav.home') }}<ArrowRight aria-hidden="true" /></RouterLink>
            </div>
        </footer>
    </div>
</template>

<style src="./module-preview.css"></style>
