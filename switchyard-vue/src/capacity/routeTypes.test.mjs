import assert from 'node:assert/strict'
import test from 'node:test'
import { inferStationRouteType, isHomeSignalType, isStationBoundaryRouteEnd, isThroughRouteType } from './routeTypes.ts'
import { getStationRouteHighlightColor, routeHighlightColors } from './routeColors.ts'

test('through routes join boundary signals in either direction without replacing arrival/departure classification', () => {
    const boundaries = ['StationEntrance', 'StationExit', 'StationEntranceAndExit', 'entrance', 'exit', 'entranceAndExit']
    for (const start of boundaries) for (const end of boundaries) {
        assert.equal(inferStationRouteType(start, end), 'Through')
    }
    for (const boundary of boundaries) {
        assert.equal(inferStationRouteType(boundary, 'DepartureSignal'), 'Arrival')
        assert.equal(inferStationRouteType('DepartureSignal', boundary), 'Departure')
        assert.equal(inferStationRouteType(boundary, 'LocomotiveDepot'), 'Locomotive')
        assert.equal(inferStationRouteType(boundary, 'ShuntingSignal'), 'Shunting')
    }
    assert.equal(inferStationRouteType('', ''), 'Shunting')
})

test('through aliases share a distinct highlight; only boundary ends and home signals qualify', () => {
    for (const type of ['Through', ' THROUGH ', 'pass', '通过', '通过进路']) {
        assert.equal(isThroughRouteType(type), true)
        assert.equal(getStationRouteHighlightColor(type), routeHighlightColors.through)
    }
    assert.notEqual(routeHighlightColors.through, routeHighlightColors.arrival)
    assert.notEqual(routeHighlightColors.through, routeHighlightColors.departure)
    for (const type of ['home', 'HomeSignal', 'HomeSignalDouble', '进站信号机']) assert.equal(isHomeSignalType(type), true)
    for (const type of ['', 'departure', 'shunting', 'DepartureSignal']) {
        assert.equal(isHomeSignalType(type), false)
        assert.equal(isStationBoundaryRouteEnd(type), false)
    }
})
