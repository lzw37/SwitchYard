import * as THREE from 'three'

export type StationEnvironmentMode = 'city' | 'countryside' | 'off'

/** Dimensions in local metres. X runs along the station and Z points towards the foreground. */
export function getSceneryFrame(width: number, depth: number, gauge: number) {
    const metre = Math.min(1.5, gauge / 1.435)
    return {
        metre,
        length: THREE.MathUtils.clamp(Math.max(width, depth) / metre + 28, 150, 640),
        boundary: Math.min(width, depth) / (2 * metre) + Math.max(3.2, 3 * gauge / metre),
        rotationY: depth > width ? Math.PI / 2 : 0,
    }
}

/** Batch stationary objects of the same shape, preserving per-instance colours. */
export class SceneryInstances<Shape extends string> {
    private batches = new Map<Shape, { matrix: THREE.Matrix4; color: number }[]>()
    private transform = new THREE.Object3D()
    private geometries: Record<Shape, THREE.BufferGeometry>
    private unshadowed?: Shape

    constructor(geometries: Record<Shape, THREE.BufferGeometry>, unshadowed?: Shape) {
        this.geometries = geometries
        this.unshadowed = unshadowed
    }

    add(shape: Shape, color: number, x: number, y: number, z: number,
        width: number, height: number, depth: number, pitch = 0, roll = 0) {
        this.transform.position.set(x, y, z)
        this.transform.scale.set(width, height, depth)
        this.transform.rotation.set(pitch, 0, roll)
        this.transform.updateMatrix()
        const batch = this.batches.get(shape) ?? []
        batch.push({ matrix: this.transform.matrix.clone(), color })
        this.batches.set(shape, batch)
    }

    build() {
        const group = new THREE.Group()
        const material = new THREE.MeshStandardMaterial({ roughness: 0.84, flatShading: true })
        const tint = new THREE.Color()
        for (const shape of Object.keys(this.geometries) as Shape[]) {
            const instances = this.batches.get(shape) ?? []
            const mesh = new THREE.InstancedMesh(this.geometries[shape], material, instances.length)
            instances.forEach(({ matrix, color }, index) => {
                mesh.setMatrixAt(index, matrix)
                mesh.setColorAt(index, tint.setHex(color))
            })
            mesh.castShadow = shape !== this.unshadowed
            mesh.receiveShadow = true
            group.add(mesh)
        }
        return group
    }
}
