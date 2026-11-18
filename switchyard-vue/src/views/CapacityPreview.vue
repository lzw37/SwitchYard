<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ArrowRight, Check, Connection, DataAnalysis, Film, MapLocation, Operation, SetUp } from '@element-plus/icons-vue'
import CapacityPreviewMedia from '@/components/CapacityPreviewMedia.vue'

// A checkout may omit these optional screenshots, including the entire directory.
const capacityImages = import.meta.glob<string>('/src/assets/capacity_fig/*', {
    eager: true,
    query: '?url',
    import: 'default',
})
const imageUrl = (filename: string) => capacityImages[`/src/assets/capacity_fig/${filename}`]

const { t, locale } = useI18n({ useScope: 'global' })
const features = [
    { key: 'layout', icon: MapLocation },
    { key: 'routes', icon: Connection },
    { key: 'planning', icon: Operation },
    { key: 'solving', icon: SetUp },
    { key: 'analysis', icon: DataAnalysis },
    { key: 'playback', icon: Film },
]

const overviewMedia = { src: imageUrl('2.png') }
const showcases = [
    { key: 'layout', images: [{ key: 'station', src: imageUrl('Station_layout_and_route_design.png') }] },
    { key: 'planning', images: [{ key: 'process', src: imageUrl('Operation_process_editor.png') }, { key: 'plan', src: imageUrl('Train_operation_plan.png') }] },
    { key: 'analysis', images: [{ key: 'occupancy', src: imageUrl('Operation_chart_and_section_occupancy.png') }, { key: 'capacity', src: imageUrl('Bottleneck_analysis_and_capacity summaries.png') }] },
    { key: 'playback', images: [{ key: 'twoDimensional', src: imageUrl('2D_operation_playback.gif') }, { key: 'threeDimensional', src: imageUrl('3D_operation_playback.gif') }] },
].map(item => ({ ...item, images: item.images.filter(image => image.src) }))

function toggleLocale() {
    locale.value = locale.value === 'zh' ? 'en' : 'zh'
    localStorage.setItem('locale', locale.value)
}

</script>

<template>
    <div class="capacity-preview">
        <a class="skip-link" href="#capacity-content">{{ t('capacityPreview.nav.features') }}</a>
        <header class="preview-header">
            <nav class="container header-content" :aria-label="t('capacityPreview.nav.label')">
                <RouterLink to="/" class="brand" :aria-label="`SwitchYard · ${t('capacityPreview.nav.home')}`">
                    SwitchYard<span class="brand-dot">.</span>
                </RouterLink>
                <div class="header-actions">
                    <div class="section-links">
                        <a href="#capacity-features">{{ t('capacityPreview.nav.features') }}</a>
                        <a href="#capacity-workflow">{{ t('capacityPreview.nav.workflow') }}</a>
                        <a href="#capacity-showcase">{{ t('capacityPreview.nav.showcase') }}</a>
                        <a href="#capacity-roadmap">{{ t('capacityPreview.nav.roadmap') }}</a>
                    </div>
                    <RouterLink to="/" class="home-link">{{ t('capacityPreview.nav.home') }}</RouterLink>
                    <button type="button" class="lang-toggle" @click="toggleLocale"
                        :aria-label="locale === 'zh' ? t('home.lang.switchToEn') : t('home.lang.switchToZh')">
                        {{ locale === 'zh' ? 'EN' : '中文' }}
                    </button>
                </div>
            </nav>
        </header>

        <main id="capacity-content">
            <section class="preview-hero" aria-labelledby="capacity-title">
                <div class="container hero-grid" :class="{ 'without-media': !overviewMedia.src }">
                    <div class="hero-copy">
                        <p class="eyebrow">{{ t('capacityPreview.hero.eyebrow') }}</p>
                        <p class="product-label">{{ t('capacityPreview.hero.label') }}</p>
                        <h1 id="capacity-title">{{ t('capacityPreview.hero.title') }}<span>{{ t('capacityPreview.hero.accent') }}</span></h1>
                        <p class="hero-description">{{ t('capacityPreview.hero.description') }}</p>
                        <a href="#capacity-roadmap" class="release-note">{{ t('capacityPreview.roadmap.preview') }}</a>
                        <div class="hero-actions">
                            <a href="#capacity-features" class="button button-outline">{{ t('capacityPreview.hero.secondary') }}</a>
                        </div>
                        <ul class="hero-tags">
                            <li v-for="index in 3" :key="index"><Check aria-hidden="true" />{{ t(`capacityPreview.hero.tag${index}`) }}</li>
                        </ul>
                    </div>
                    <CapacityPreviewMedia v-if="overviewMedia.src" class="hero-media" kind="image" v-bind="overviewMedia"
                        :title="t('capacityPreview.hero.mediaTitle')" :caption="t('capacityPreview.hero.mediaCaption')" />
                </div>
            </section>

            <section id="capacity-features" class="section section-tinted" aria-labelledby="features-title">
                <div class="container">
                    <div class="section-heading">
                        <p class="eyebrow">{{ t('capacityPreview.features.eyebrow') }}</p>
                        <h2 id="features-title">{{ t('capacityPreview.features.title') }}</h2>
                        <p>{{ t('capacityPreview.features.description') }}</p>
                    </div>
                    <div class="features-grid">
                        <article v-for="feature in features" :key="feature.key" class="feature-card">
                            <span class="feature-icon"><component :is="feature.icon" aria-hidden="true" /></span>
                            <h3>{{ t(`capacityPreview.features.${feature.key}.title`) }}</h3>
                            <p>{{ t(`capacityPreview.features.${feature.key}.description`) }}</p>
                        </article>
                    </div>
                </div>
            </section>

            <section id="capacity-workflow" class="section" aria-labelledby="workflow-title">
                <div class="container">
                    <div class="section-heading">
                        <p class="eyebrow">{{ t('capacityPreview.workflow.eyebrow') }}</p>
                        <h2 id="workflow-title">{{ t('capacityPreview.workflow.title') }}</h2>
                        <p>{{ t('capacityPreview.workflow.description') }}</p>
                    </div>
                    <ol class="workflow-grid">
                        <li v-for="index in 4" :key="index" class="workflow-step">
                            <span class="step-number" aria-hidden="true">0{{ index }}</span>
                            <h3>{{ t(`capacityPreview.workflow.steps.${index - 1}.title`) }}</h3>
                            <p>{{ t(`capacityPreview.workflow.steps.${index - 1}.description`) }}</p>
                        </li>
                    </ol>
                </div>
            </section>

            <section id="capacity-showcase" class="section section-tinted" aria-labelledby="showcase-title">
                <div class="container">
                    <div class="section-heading">
                        <p class="eyebrow">{{ t('capacityPreview.showcase.eyebrow') }}</p>
                        <h2 id="showcase-title">{{ t('capacityPreview.showcase.title') }}</h2>
                        <p>{{ t('capacityPreview.showcase.description') }}</p>
                    </div>
                    <article v-for="item in showcases" :key="item.key" :id="`capacity-${item.key}`" class="showcase-row"
                        :class="{ 'has-image-pair': item.images.length > 1, 'without-media': !item.images.length }">
                        <div class="showcase-copy">
                            <p class="eyebrow">{{ t(`capacityPreview.showcase.${item.key}.label`) }}</p>
                            <h3>{{ t(`capacityPreview.showcase.${item.key}.title`) }}</h3>
                            <p>{{ t(`capacityPreview.showcase.${item.key}.description`) }}</p>
                            <ul class="showcase-points">
                                <li v-for="point in 3" :key="point"><Check aria-hidden="true" />
                                    <span>{{ t(`capacityPreview.showcase.${item.key}.points.${point - 1}`) }}</span>
                                </li>
                            </ul>
                        </div>
                        <div v-if="item.images.length" class="showcase-images">
                            <CapacityPreviewMedia v-for="image in item.images" :key="image.key" kind="image" :src="image.src"
                                :title="t(`capacityPreview.showcase.${item.key}.images.${image.key}.title`)"
                                :caption="t(`capacityPreview.showcase.${item.key}.images.${image.key}.caption`)" />
                        </div>
                    </article>
                </div>
            </section>

            <section id="capacity-roadmap" class="section" aria-labelledby="roadmap-title">
                <div class="container">
                    <div class="section-heading">
                        <p class="eyebrow">{{ t('capacityPreview.roadmap.eyebrow') }}</p>
                        <h2 id="roadmap-title">{{ t('capacityPreview.roadmap.title') }}</h2>
                        <p>{{ t('capacityPreview.roadmap.description') }}</p>
                    </div>
                    <p class="roadmap-release">{{ t('capacityPreview.roadmap.preview') }}</p>
                    <ol class="roadmap-grid">
                        <li v-for="index in 3" :key="index" class="roadmap-phase">
                            <p class="phase-label">
                                <span class="phase-number" aria-hidden="true">0{{ index }}</span>
                                {{ t(`capacityPreview.roadmap.phases.${index - 1}.label`) }}
                            </p>
                            <h3>{{ t(`capacityPreview.roadmap.phases.${index - 1}.title`) }}</h3>
                            <p class="phase-description">{{ t(`capacityPreview.roadmap.phases.${index - 1}.description`) }}</p>
                            <ul class="phase-points">
                                <li v-for="point in 3" :key="point">{{ t(`capacityPreview.roadmap.phases.${index - 1}.points.${point - 1}`) }}</li>
                            </ul>
                        </li>
                    </ol>
                    <article class="roadmap-outlook">
                        <div>
                            <p class="eyebrow">{{ t('capacityPreview.roadmap.outlook.label') }}</p>
                            <h3>{{ t('capacityPreview.roadmap.outlook.title') }}</h3>
                        </div>
                        <p>{{ t('capacityPreview.roadmap.outlook.description') }}</p>
                    </article>
                </div>
            </section>

            <section class="section closing-section" aria-labelledby="start-title">
                <div class="container closing-content">
                    <p class="eyebrow">{{ t('capacityPreview.cta.eyebrow') }}</p>
                    <h2 id="start-title">{{ t('capacityPreview.cta.title') }}</h2>
                    <p class="closing-description">{{ t('capacityPreview.cta.description') }}</p>
                    <p class="usage-note">{{ t('capacityPreview.cta.note') }}</p>
                </div>
            </section>
        </main>

        <footer class="preview-footer">
            <div class="container footer-content">
                <p>{{ t('capacityPreview.footer') }}</p>
                <RouterLink to="/">{{ t('capacityPreview.nav.home') }}<ArrowRight aria-hidden="true" /></RouterLink>
            </div>
        </footer>
    </div>
</template>

<style scoped src="./capacity-preview.css"></style>
