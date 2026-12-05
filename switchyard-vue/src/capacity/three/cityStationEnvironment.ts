import * as THREE from 'three'
import { getSceneryFrame, SceneryInstances } from './stationScenery.ts'

// Local X follows the station frontage, with the city centre on the negative Z side.
// All architectural dimensions below are in metres.
type Shape = 'building' | 'street' | 'crown' | 'clock'
type CityGeometry = SceneryInstances<Shape>

const paving = 0xc9c4b7
const asphalt = 0x535e62
const limestone = 0xe7dac3
const steel = 0x47646b
const glass = 0x547c88
const copper = 0xa6593c
const leafColors = [0x58805c, 0x769252, 0x547761, 0x839b62]

function addTree(city: CityGeometry, x: number, z: number, height: number, variant: number) {
    const radius = height * 0.27
    city.add('building', 0x766653, x, height * 0.28, z, 0.32, height * 0.56, 0.32)
    city.add('crown', leafColors[variant % 4]!, x, height * 0.70, z, radius, height * 0.30, radius)
    city.add('crown', leafColors[(variant + 1) % 4]!, x + radius * 0.48, height * 0.66,
        z + radius * 0.3, radius * 0.68, radius * 0.83, radius * 0.74)
}

function addStationHall(city: CityGeometry, z: number) {
    // A glazed train hall with a shallow barrel roof, clerestory and brick side wings.
    city.add('building', glass, 0, 3.6, z, 44, 7.2, 13)
    for (const side of [-1, 1]) {
        const face = z + side * 6.55
        city.add('building', steel, 0, 3.65, face, 44, 0.18, 0.18)
        for (let x = -22; x <= 22; x += 2.75)
            city.add('building', limestone, x, 3.6, face, 0.18, 7.2, 0.3)
        const wingX = side * 27.5
        city.add('building', copper, wingX, 2.6, z, 11, 5.2, 11.4)
        city.add('building', glass, wingX, 2.8, z + 5.73, 8.6, 2.2, 0.12)
        city.add('building', limestone, wingX, 5.25, z, 11.6, 0.3, 12)
    }
    const edge = (i: number) => {
        const angle = -0.74 + i * 1.48 / 10
        return { z: Math.sin(angle) * 11, y: 7.25 + (Math.cos(angle) - Math.cos(0.74)) * 11 }
    }
    for (let i = 0; i < 10; i++) {
        const a = edge(i), b = edge(i + 1)
        const y = (a.y + b.y) / 2, offset = (a.z + b.z) / 2
        const length = Math.hypot(b.z - a.z, b.y - a.y)
        const pitch = -Math.atan2(b.y - a.y, b.z - a.z)
        city.add('building', i === 4 || i === 5 ? 0x729aa3 : 0xc2c9bd,
            0, y, z + offset, 45.4, 0.16, length + 0.04, pitch)
        for (let x = -22; x <= 22; x += 5.5)
            city.add('building', 0xe4e0ce, x, y + 0.10, z + offset, 0.15, 0.12, length + 0.04, pitch)
        for (const x of [-22, 22])
            city.add('building', glass, x, (7.18 + y) / 2, z + offset, 0.14, y - 7.18, b.z - a.z)
    }
    // Station clock on the track-facing elevation, entrance canopy towards the square.
    city.add('clock', steel, 0, 6.05, z + 6.85, 2.35, 2.35, 0.24)
    city.add('clock', 0xf5ead4, 0, 6.05, z + 7, 1.98, 1.98, 0.08)
    city.add('building', steel, -0.18, 6.19, z + 7.07, 0.10, 0.55, 0.09, 0, 0.92)
    city.add('building', steel, 0.23, 6.28, z + 7.07, 0.08, 0.74, 0.09, 0, -0.78)
    city.add('building', limestone, 0, 3.45, z - 8.3, 27, 0.28, 4.1)
    for (const x of [-12, -4, 4, 12]) city.add('building', steel, x, 1.72, z - 10, 0.22, 3.44, 0.22)
}

function addRoad(city: CityGeometry, length: number, z: number, crossings: number[]) {
    city.add('street', paving, 0, 0.04, z, length, 0.12, 12)
    city.add('street', asphalt, 0, 0.105, z, length, 0.04, 7.2)
    for (let x = -length / 2 + 4; x < length / 2 - 2; x += 8) {
        if (crossings.every(crossing => Math.abs(crossing - x) > 3.6))
            city.add('street', 0xd3c79e, x, 0.14, z, 3, 0.025, 0.13)
    }
    for (const x of crossings) for (let i = -3; i <= 3; i++)
        city.add('street', 0xe9e3cf, x, 0.145, z + i * 0.92, 2.8, 0.03, 0.45)
}

function addVehicle(city: CityGeometry, x: number, z: number, bus: boolean, color: number) {
    const length = bus ? 10 : 4.3
    const width = bus ? 2.4 : 1.8
    city.add('building', 0x343c40, x, 0.39, z, length * 0.91, 0.51, width * 0.93)
    city.add('building', color, x, 0.87, z, length, 0.78, width)
    city.add('building', 0x3e5962, x, bus ? 1.87 : 1.5, z, bus ? length * 0.98 : 2.65,
        bus ? 1.24 : 0.53, width * 0.92)
    city.add('building', color, x, bus ? 2.53 : 1.8, z, bus ? length : 2.45, 0.15, width * 0.96)
    if (bus) for (let i = -4; i <= 4; i += 2)
        city.add('building', color, x + i, 1.9, z, 0.10, 1.25, width * 0.95)
}

const facades = [0xb1775f, 0xb4b8af, 0xc4a888, 0x82999d, 0x9a8072]

function addCityBlock(city: CityGeometry, x: number, z: number, width: number, depth: number,
    floors: number, variant: number) {
    const height = floors * 3.2
    const facade = facades[variant % facades.length]!
    const glazing = variant % 2 ? 0x516f7a : 0x586868
    city.add('building', facade, x, height / 2, z, width, height, depth)
    for (let floor = 0; floor < floors; floor++) {
        const y = 2.05 + floor * 3.2
        for (const side of [-1, 1]) {
            city.add('building', glazing, x, y, z + side * depth / 2, width - 1.1, 1.63, 0.15)
            city.add('building', glazing, x + side * width / 2, y, z, 0.15, 1.63, depth - 1.2)
        }
    }
    for (const side of [-1, 1]) {
        for (let bay = -width / 2 + 3; bay < width / 2 - 1; bay += 3.4)
            city.add('building', facade, x + bay, height / 2, z + side * depth / 2, 0.4, height, 0.20)
        for (let bay = -depth / 2 + 3; bay < depth / 2 - 1; bay += 3.4)
            city.add('building', facade, x + side * width / 2, height / 2, z + bay, 0.20, height, 0.4)
    }
    city.add('building', limestone, x, height, z, width + 0.6, 0.42, depth + 0.6)
    city.add('building', 0x969e97, x + width * 0.15, height + 0.95, z, width * 0.36, 1.8, depth * 0.44)
}

function addOfficeTower(city: CityGeometry, x: number, z: number, width: number, floors: number) {
    const height = floors * 3.35
    city.add('building', 0x68848a, x, height / 2, z, width, height, 14)
    for (const side of [-1, 1]) {
        for (let bay = -width / 2 + 0.25; bay < width / 2; bay += 2.8)
            city.add('building', 0xd0caba, x + bay, height / 2, z + side * 7, 0.25, height, 0.36)
        city.add('building', 0xc7bda7, x + side * width / 2, height / 2, z + 3.8, 0.3, height, 4.6)
    }
    for (let y = 6.7; y < height; y += 6.7)
        city.add('building', steel, x, y, z, width + 0.16, 0.2, 14.2)
    city.add('building', 0xb3bcb5, x, height + 1.9, z - 1.2, width * 0.76, 3.8, 9.6)
    city.add('building', steel, x, height + 4.05, z - 1.2, width * 0.79, 0.5, 10)
}

function addPark(city: CityGeometry, length: number, nearRoadZ: number) {
    // A neighbourhood green across the tracks. The crosspaths meet the zebra crossings.
    const z = nearRoadZ + 19
    const lawn = 0x75915f
    city.add('street', lawn, 0, 0.02, z, length, 0.1, 26)
    city.add('street', paving, 0, 0.08, z + 1, length, 0.12, 2.6)
    const squareWidth = 23
    city.add('street', 0xd1bea2, 0, 0.14, z - 4, squareWidth, 0.12, 18)
    city.add('building', limestone, 0, 0.36, z - 3, 10.4, 0.48, 4.4)
    city.add('street', 0x508e93, 0, 0.61, z - 3, 9.8, 0.06, 3.8)
    const sections = Math.floor(length / 32)
    const sectionWidth = length / sections
    for (let i = 0; i < sections; i++) {
        const x = (i + 0.5) * sectionWidth - length / 2
        if (i > 0)
            city.add('street', paving, x - sectionWidth / 2, 0.10, z - 5.9, 2.4, 0.14, 14.2)
        if (Math.abs(x) < squareWidth / 2) continue
        if (i % 4 === 0 || i % 4 === 3) {
            // Single-storey shops face the avenue, leaving an open view over the roofs.
            const width = i % 4 === 0 ? 17 : 12
            city.add('building', i % 4 === 0 ? copper : 0xc1a17e, x, 1.95, z - 6, width, 3.9, 7)
            city.add('building', glass, x, 1.8, z - 9.5, width - 1.2, 2.3, 0.15)
            city.add('building', 0x597c76, x, 3.18, z - 10, width, 0.32, 1.6)
            city.add('building', limestone, x, 4, z - 6, width + 0.6, 0.32, 7.6)
        } else {
            addTree(city, x - 3, z - 5, 6.8, i + 2)
            addTree(city, x + 2, z - 7, 4.6, i)
        }
        addTree(city, x + 4 - (i % 3) * 3, z + 5 + (i % 3), 6.3 + i % 3, i)
        city.add('building', steel, x, 0.27, z + 3, 1.7, 0.5, 0.45)
        city.add('building', 0xa37f58, x, 0.55, z + 3, 2.4, 0.14, 0.56)
    }
}

export function createCityStationEnvironment(width: number, depth: number, gauge: number) {
    const box = new THREE.BoxGeometry()
    const city = new SceneryInstances<Shape>({
        building: box, street: box, crown: new THREE.IcosahedronGeometry(1, 1),
        clock: new THREE.CylinderGeometry(0.5, 0.5, 1, 32).rotateX(Math.PI / 2),
    }, 'street')
    const { metre, length, boundary, rotationY } = getSceneryFrame(width, depth, gauge)
    const hallZ = -boundary - 8.5
    const boulevardZ = hallZ - 23
    const nearRoadZ = boundary + 10
    const blocks = Math.floor(length / 32)
    const blockWidth = length / blocks
    const sideCrossing = blockWidth * (blocks % 2 ? 1.5 : 1)
    const crossings = [-sideCrossing, 0, sideCrossing]

    city.add('street', paving, 0, 0.01, hallZ - 4.5, length, 0.09, 26)
    addStationHall(city, hallZ)
    addRoad(city, length, boulevardZ, crossings)
    addRoad(city, length, nearRoadZ, crossings)
    addPark(city, length, nearRoadZ)
    city.add('street', 0x91a17a, 0, 0.025, boundary + 2, length, 0.10, 4)
    city.add('street', 0x939f86, 0, -0.02, boulevardZ - 26, length, 0.12, 40)
    for (let i = 0; i < blocks; i++) {
        const x = (i + 0.5) * blockWidth - length / 2
        const variant = (i * 7 + 3) % 11
        const z = boulevardZ - 14
        const towerX = x + (i % 2 ? 3 : -3)
        city.add('street', paving, x, 0.08, boulevardZ - 24, blockWidth - 5, 0.16, 36)
        addCityBlock(city, x, z, blockWidth * 0.70, 10 + i % 3, 3 + variant % 3, variant)
        const towerWidth = blockWidth * (0.40 + (i % 3) * 0.07)
        const floors = 5 + (variant * 3) % 8
        if (variant % 3 === 0) addOfficeTower(city, towerX, boulevardZ - 32, towerWidth, floors)
        else addCityBlock(city, towerX, boulevardZ - 32, towerWidth, 13 + variant % 4, floors, variant + 2)
        if (i > 0) city.add('street', asphalt, x - blockWidth / 2, 0.10, boulevardZ - 23,
            5, 0.06, 39)
        for (const dx of [-blockWidth / 4, blockWidth / 4]) {
            addTree(city, x + dx, boundary + 1.7, 3.6 + i % 2 * 0.4, i)
            addTree(city, x + dx, boulevardZ - 4.9, 5.2 + i % 3 * 0.4, i + 1)
        }
        if (Math.abs(x) - blockWidth / 2 > 33) {
            city.add('street', 0x829b70, x, 0.13, hallZ, blockWidth - 4, 0.22, 11)
            addTree(city, x - 6, hallZ + 2, 7.2, i + 2)
            addTree(city, x + 4, hallZ - 1, 5.8, i)
        }
        // Cantilevered streetlights along the station square.
        city.add('building', steel, x, 2.5, boulevardZ + 4.6, 0.16, 5, 0.16)
        city.add('building', limestone, x, 5, boulevardZ + 4.2, 0.44, 0.18, 1.2)
        if (i % 2 === 0) addVehicle(city, x + 4, nearRoadZ + 1.8, false, [copper, steel, limestone][i % 3]!)
    }
    addVehicle(city, -9, boulevardZ + 1.8, true, 0x488783)
    addVehicle(city, 12, boulevardZ - 1.8, false, 0xbf9a4d)

    const group = city.build()
    group.name = 'City station district'
    group.scale.setScalar(metre)
    group.rotation.y = rotationY
    return group
}
