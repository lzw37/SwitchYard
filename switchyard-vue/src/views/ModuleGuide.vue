<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import ModulePreviewLayout from '@/components/ModulePreviewLayout.vue'
import HomeDiagram from '@/components/home/HomeDiagram.vue'
import { moduleFeatures } from '@/components/home/moduleFeatures'

defineProps<{ moduleKey: 'hump' | 'sketchlayout' }>()
const { t, tm, rt } = useI18n({ useScope: 'global' })
</script>

<template>
    <ModulePreviewLayout :module-key="moduleKey" :sections="['features', 'workflow', 'results']">
        <section class="preview-hero" aria-labelledby="guide-title">
            <div class="container hero-grid">
                <div class="hero-copy">
                    <h1 id="guide-title">{{ t(`home.features.modules.${moduleKey}.title`) }}</h1>
                    <p class="hero-description">{{ t(`homepage.tools.${moduleKey}.description`) }}</p>
                    <div class="hero-actions">
                        <RouterLink :to="{ name: moduleKey }" class="button button-outline">
                            {{ t(`homepage.tools.${moduleKey}.link`) }}
                        </RouterLink>
                    </div>
                </div>
                <figure class="preview-media">
                    <HomeDiagram :kind="moduleKey" class="guide-diagram" />
                    <figcaption>{{ t(`moduleGuide.${moduleKey}.caption`) }}</figcaption>
                </figure>
            </div>
        </section>

        <section :id="`${moduleKey}-features`" class="section container" aria-labelledby="features-title">
            <div class="section-heading"><h2 id="features-title">{{ t('moduleGuide.nav.features') }}</h2></div>
            <div class="features-grid guide-features">
                <article v-for="item in moduleFeatures[moduleKey]" :key="item" class="feature-card">
                    <h3>{{ t(`home.features.modules.${moduleKey}.items.${item}.title`) }}</h3>
                    <p>{{ t(`home.features.modules.${moduleKey}.items.${item}.description`) }}</p>
                </article>
            </div>
        </section>

        <section :id="`${moduleKey}-workflow`" class="section container" aria-labelledby="workflow-title">
            <div class="section-heading"><h2 id="workflow-title">{{ t('moduleGuide.nav.workflow') }}</h2></div>
            <ol class="workflow-grid">
                <li v-for="(step, index) in tm(`moduleGuide.${moduleKey}.steps`)" :key="index" class="workflow-step">
                    <span class="step-number" aria-hidden="true">{{ String(Number(index) + 1).padStart(2, '0') }}</span>
                    <h3>{{ rt(step.title) }}</h3>
                    <p>{{ rt(step.description) }}</p>
                </li>
            </ol>
        </section>

        <section :id="`${moduleKey}-results`" class="closing-section" aria-labelledby="results-title">
            <div class="container">
                <h2 id="results-title">{{ t('moduleGuide.nav.results') }}</h2>
                <dl class="guide-results">
                    <div v-for="(result, index) in tm(`moduleGuide.${moduleKey}.results`)" :key="index">
                        <dt>{{ rt(result.title) }}</dt>
                        <dd>{{ rt(result.description) }}</dd>
                    </div>
                </dl>
            </div>
        </section>
    </ModulePreviewLayout>
</template>

<style scoped>
.guide-diagram { height: auto; border-radius: 4px; background: #f3f4ef; }
.guide-results { margin: 28px 0 0; }
.guide-results div { display: grid; grid-template-columns: minmax(160px, 1fr) 3fr; gap: 24px; padding: 18px 0; border-top: 1px solid var(--preview-line); }
.guide-results dt { font-weight: 550; }
.guide-results dd { margin: 0; color: var(--preview-muted); line-height: 1.85; }
@media (min-width: 761px) {
    .module-preview .guide-features { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 600px) {
    .guide-results div { grid-template-columns: 1fr; gap: 6px; }
}
</style>
