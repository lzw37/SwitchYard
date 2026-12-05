import * as THREE from 'three'
import { getSceneryFrame, SceneryInstances } from './stationScenery.ts'

type RuralProps = SceneryInstances<'timber' | 'round' | 'foliage' | 'pine'>
type SurfacePoint = [x: number, y: number, z: number, color: number]
const { lerp, smoothstep } = THREE.MathUtils

// Hills, banks, water and field rows share a single vertex-coloured mesh.
class LandscapeSurface {
    private positions: number[] = []
    private colors: number[] = []
    private indices: number[] = []
    private color = new THREE.Color()

    patch(columns: number, rows: number, sample: (u: number, v: number) => SurfacePoint) {
        const start = this.positions.length / 3
        for (let row = 0; row <= rows; row++) {
            for (let col = 0; col <= columns; col++) {
                const [x, y, z, tint] = sample(col / columns, row / rows)
                this.positions.push(x, y, z)
                this.color.setHex(tint)
                this.colors.push(this.color.r, this.color.g, this.color.b)
                if (row === rows || col === columns) continue
                const a = start + row * (columns + 1) + col, b = a + columns + 1
                this.indices.push(a, b, a + 1, a + 1, b, b + 1)
            }
        }
    }

    build() {
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3))
        geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3))
        geometry.setIndex(this.indices)
        geometry.computeVertexNormals()
        const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96 }))
        mesh.receiveShadow = true
        return mesh
    }
}

function hillside(x: number, distance: number, halfLength: number) {
    const ridge = (crest: number, spread: number) => Math.exp(-(((distance - crest) / spread) ** 2))
    const foothills = ridge(47 + 9 * Math.sin(x / 34), 21) * (11 + 6 * Math.cos(x / 26))
    const heights = ridge(100 + 13 * Math.cos(x / 46), 31) *
        (28 + 12 * Math.sin(x / 40) + 7 * Math.cos(x / 19))
    const edge = smoothstep(halfLength - Math.abs(x), 0, 32) * smoothstep(155 - distance, 0, 24)
    return 0.08 + (foothills + heights) * edge * smoothstep(distance, 17, 32)
}

function creek(x: number) {
    return {
        center: 21 + 6 * Math.sin(x / 32) + 3.2 * Math.cos(x / 17),
        radius: 3.8 + 1.1 * Math.cos(x / 26),
    }
}

function addLandscape(surface: LandscapeSurface, half: number, boundary: number) {
    const columns = Math.ceil(half * 2 / 3)
    const verge = new THREE.Color(0x606f4b), grass = new THREE.Color(0x6e834e)
    const heather = new THREE.Color(0x305d47), tint = new THREE.Color()
    surface.patch(columns, 44, (u, v) => {
        const x = lerp(-half, half, u), distance = (1 - v) * 155
        const y = hillside(x, distance, half)
        const variation = 0.13 * Math.sin(x / 16 + distance / 13) + 0.10 * Math.cos(x / 8 - distance / 23)
        tint.lerpColors(grass, heather, THREE.MathUtils.clamp(y / 49 + variation, 0, 1))
        const blend = smoothstep(half - Math.abs(x), 0, 12) * smoothstep(distance, 0, 9) * smoothstep(155 - distance, 0, 14)
        tint.lerp(verge, 1 - blend)
        return [x, y, -boundary - distance, tint.getHex()]
    })
    // The dirt lane follows the level terrace below the wooded slopes.
    surface.patch(columns, 1, (u, v) => {
        const x = lerp(-half, half, u)
        return [x, 0.13, -boundary - 13 + 2.8 * Math.sin(x / 27) + v * 2.6, 0xb29c76]
    })

    // Cut the stream into the meadow, with gravel at the waterline on both banks.
    surface.patch(columns, 9, (u, v) => {
        const x = lerp(-half, half, u), { center, radius } = creek(x)
        const bank: [number, number, number][] = [
            [0, 0.08, 0x606f4b], [center - radius - 4, 0.78, 0x71854f],
            [center - radius - 1.4, 0.83, 0x7a8b64], [center - radius, 0.08, 0xb2aa87],
            [center, 0.06, 0x70877b], [center + radius, 0.08, 0xb2aa87],
            [center + radius + 1.4, 0.83, 0x7d8e60], [center + radius + 4, 0.78, 0x8c995e],
            [78, 0.78, 0x788753], [92, 0.06, 0x606f4b],
        ]
        const [distance, y, color] = bank[Math.round(v * 9)]!
        return [x, y, boundary + distance, color]
    })
    surface.patch(columns, 2, (u, v) => {
        const x = lerp(-half, half, u), { center, radius } = creek(x)
        return [x, 0.17, boundary + center + (v * 2 - 1) * (radius + 0.15), v === 0.5 ? 0x38777c : 0x65918b]
    })
}

function addFields(surface: LandscapeSurface, props: RuralProps, half: number, boundary: number, bridgeX: number) {
    const count = Math.max(3, Math.round(2 * half / 67))
    const fieldColors = [0xb19650, 0x768537, 0x9e834d, 0x657d48]
    for (let i = 0; i < count; i++) {
        const left = lerp(-half + 5, half - 8, i / count), right = lerp(-half + 5, half - 8, (i + 1) / count)
        if (bridgeX >= left - 6 && bridgeX <= right + 6) continue
        const end = 72 + 4 * Math.cos(i * 1.7)
        const point = (u: number, v: number, y: number, color: number): SurfacePoint => {
            const x = lerp(left + 1.5, right - 1.5, u) + 4 * v
            const { center, radius } = creek(x)
            return [x, y, boundary + lerp(center + radius + 6 + i % 3, end - 4 * u, v), color]
        }
        surface.patch(12, 1, (u, v) => point(u, v, 0.86, fieldColors[i % 4]!))
        const rows = Math.floor((right - left) / 3.2)
        for (let row = 1; row < rows; row++) {
            surface.patch(1, 1, (u, v) => point((row + u * 0.21) / rows, lerp(0.035, 0.965, v),
                0.91, i % 2 ? 0x677636 : 0xbca15f))
        }
        if (i % 2 === 0) for (let bale = 0; bale < 3; bale++) {
            const [x, , z] = point(0.23 + bale * 0.21, 0.3 + (bale % 2) * 0.35, 0, 0)
            props.add('round', 0xb89655, x, 1.65, z, 1.6, 2.1, 1.6, Math.PI / 2)
        }
        // Short hedgerows mark plot boundaries and leave gaps for farm access.
        if (i % 2 === 1) for (let shrub = 0; shrub < 10; shrub++) {
            const [x, , z] = point(0, 0.2 + shrub * 0.064, 0, 0)
            props.add('foliage', shrub % 3 ? 0x5f7441 : 0x75804a, x - 1.3, 1.3, z, 1.2, 1.1 + shrub % 3 * 0.25, 1.9)
        }
    }
}

function addFootbridge(surface: LandscapeSurface, props: RuralProps, x: number, boundary: number) {
    const { center, radius } = creek(x)
    const z = boundary + center, span = radius * 2 + 5
    surface.patch(1, 1, (u, v) => [x + (u - 0.5) * 2, lerp(0.19, 0.94, v), lerp(boundary, z - span / 2, v), 0xb39c79])
    surface.patch(1, 1, (u, v) => [x + (u - 0.5) * 2 + 5 * v, 0.91, lerp(z + span / 2, boundary + 82, v), 0xb39c79])
    props.add('timber', 0x765a42, x, 1.02, z, 2.35, 0.32, span)
    const planks = Math.ceil(span / 0.42)
    for (let i = 0; i < planks; i++)
        props.add('timber', i % 3 ? 0xa1825a : 0x987552, x, 1.23, z + span * ((i + 0.5) / planks - 0.5),
            2.5, 0.12, span / planks - 0.025)
    for (const side of [-1, 1]) {
        props.add('timber', 0x866644, x + side * 1.15, 2.15, z, 0.13, 0.16, span)
        for (let i = 0; i <= 4; i++)
            props.add('timber', 0x65523d, x + side * 1.15, 1.13, z + span * (i / 4 - 0.5), 0.17, 2.16, 0.17)
    }
}

function addTree(props: RuralProps, x: number, y: number, z: number, h: number, pine: boolean, shade: number) {
    props.add('round', 0x66503a, x, y + h * 0.3, z, h * 0.06, h * 0.60, h * 0.06)
    if (pine) {
        props.add('pine', shade, x, y + h * 0.52, z, h * 0.26, h * 0.65, h * 0.26)
        props.add('pine', shade, x, y + h * 0.76, z, h * 0.19, h * 0.52, h * 0.19)
    } else {
        props.add('foliage', shade, x, y + h * 0.68, z, h * 0.31, h * 0.35, h * 0.28)
        props.add('foliage', shade, x - h * 0.19, y + h * 0.59, z + h * 0.1, h * 0.23, h * 0.23, h * 0.21)
    }
}

function addWoodland(props: RuralProps, half: number, boundary: number, bridgeX: number) {
    // A fixed seed keeps groves and riverbank stones in place on re-entry.
    let seed = 39571
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
    const pines = [0x345743, 0x3e6450, 0x476e50], leaves = [0x728544, 0x5b793f, 0x8f914a]
    for (let grove = 0; grove < Math.ceil(half / 7); grove++) {
        const cx = (random() * 2 - 1) * (half - 20), cd = 31 + random() ** 1.3 * 85
        const pine = cd > 54
        const count = 7 + Math.floor(random() * 13)
        for (let tree = 0; tree < count; tree++) {
            const x = cx + (random() - 0.5) * 32, distance = cd + (random() - 0.5) * 16
            const h = 4.4 + random() * 6.1
            addTree(props, x, hillside(x, distance, half) - 0.22, -boundary - distance, h, pine,
                (pine ? pines : leaves)[Math.floor(random() * 3)]!)
        }
    }
    for (let x = -half + 7; x < half - 7; x += 3 + random() * 5) {
        if (Math.abs(x - bridgeX) < 7) continue
        const { center, radius } = creek(x), side = random() > 0.5 ? 1 : -1
        const z = boundary + center + side * (radius + 2.5)
        if (random() < 0.30) addTree(props, x, 0.72, z, 3.2 + random() * 3.4, false, leaves[Math.floor(random() * 3)]!)
        else {
            const size = 0.55 + random() * 1.4
            props.add('foliage', 0x858575, x, 0.32, z - side * 2.1, size, size * 0.65, size * 0.8)
            props.add('foliage', 0x697c4e, x + 1.4, 0.86, z, 1.2, 0.9, 0.9)
        }
    }
}

function addLinesideHut(props: RuralProps, x: number, z: number) {
    props.add('timber', 0xc6b79b, x, 1.53, z, 10, 2.9, 5.3)
    for (const side of [-1, 1]) {
        props.add('timber', 0x74584c, x, 3.67, z + side * 1.46, 10.8, 0.26, 3.34, side * 0.44)
        props.add('timber', 0x59625c, x + side * 3.3, 1.78, z + 2.68, 1.64, 1.0, 0.12)
    }
    props.add('timber', 0x665346, x, 1.12, z + 2.69, 1.18, 2.1, 0.15)
    props.add('timber', 0x836656, x - 3.5, 4.02, z - 0.7, 0.65, 1.65, 0.7)
}

export function createCountrysideStationEnvironment(width: number, depth: number, gauge: number) {
    const { metre, length, boundary, rotationY } = getSceneryFrame(width, depth, gauge)
    const half = length / 2 + 30, bridgeX = -half * 0.24
    const surface = new LandscapeSurface()
    const props: RuralProps = new SceneryInstances({
        timber: new THREE.BoxGeometry(), round: new THREE.CylinderGeometry(0.5, 0.5, 1, 10),
        foliage: new THREE.IcosahedronGeometry(1, 1), pine: new THREE.ConeGeometry(1, 1, 8),
    })
    addLandscape(surface, half, boundary)
    addFields(surface, props, half, boundary, bridgeX)
    addFootbridge(surface, props, bridgeX, boundary)
    addWoodland(props, half, boundary, bridgeX)
    addLinesideHut(props, length * 0.12, -boundary - 5)
    const group = props.build()
    group.add(surface.build())
    group.name = 'Countryside station landscape'
    group.scale.setScalar(metre)
    group.rotation.y = rotationY
    return group
}
