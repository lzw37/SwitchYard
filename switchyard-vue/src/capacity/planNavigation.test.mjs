import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import ts from 'typescript'
const compiled = ts.transpileModule(fs.readFileSync(new URL('./planNavigation.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText
const { normalizePlanNavigation } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'))

test('plan navigation preserves explicit source and result IDs rather than selecting a default', () => {
    for (const operationPlanId of ['source-plan-2', 'sat-374072473886392320']) {
        assert.deepEqual(normalizePlanNavigation({ instanceId: 'A', stationSchemeId: 'scheme-2', operationPlanId }, 'A'),
            { instanceId: 'A', stationSchemeId: 'scheme-2', operationPlanId })
    }
})
test('stale requests cannot navigate into a different instance', () => {
    assert.equal(normalizePlanNavigation({ instanceId: 'A', stationSchemeId: 'scheme-2', operationPlanId: 'result' }, 'B'), null)
    assert.equal(normalizePlanNavigation({ instanceId: 'A', stationSchemeId: 'scheme-2', operationPlanId: 'result' }, ''), null)
})
test('incomplete scopes are rejected and valid IDs are trimmed', () => {
    for (const key of ['instanceId', 'stationSchemeId', 'operationPlanId']) {
        assert.equal(normalizePlanNavigation({ instanceId: 'A', stationSchemeId: 's', operationPlanId: 'p', [key]: ' ' }, 'A'), null)
    }
    assert.deepEqual(normalizePlanNavigation({ instanceId: ' A ', stationSchemeId: ' s ', operationPlanId: ' p ' }, 'A'),
        { instanceId: 'A', stationSchemeId: 's', operationPlanId: 'p' })
})
