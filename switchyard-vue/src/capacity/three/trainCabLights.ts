import * as THREE from 'three'

/** Per-instance lamps can switch operating ends without changing physical cab models. */
export function createTrainCabLights(model: THREE.Object3D) {
    const lamps: {
        mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
        source: THREE.MeshStandardMaterial
        material: THREE.MeshStandardMaterial
        kind: 'emu' | 'loco-front' | 'loco-rear'
    }[] = []
    model.traverse(object => {
        const kind = object.name === 'emu-lamp' ? 'emu'
            : object.name === 'loco-lamp' ? 'loco-front'
                : object.name === 'loco-tailLamp' ? 'loco-rear' : null
        if (!kind || !(object instanceof THREE.Mesh) || !(object.material instanceof THREE.MeshStandardMaterial)) return
        const mesh = object as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
        const source = mesh.material
        const material = source.clone()
        mesh.material = material
        lamps.push({ mesh, source, material, kind })
    })
    let lastState = ''
    return {
        update(isLeading: boolean, reversed: boolean) {
            const state = `${isLeading}:${reversed}`
            if (state === lastState) return
            lastState = state
            for (const { material, kind } of lamps) {
                const front = kind === 'emu' ? isLeading : kind === 'loco-front' ? !reversed : reversed
                material.color.setHex(front ? 0xfff4d3 : 0xf74c48)
                material.emissive.setHex(front ? 0xffdb95 : 0xd91b16)
                material.emissiveIntensity = front ? 1.8 : 1.1
            }
        },
        dispose() {
            for (const { mesh, source, material } of lamps) {
                mesh.material = source
                material.dispose()
            }
            lamps.length = 0
        },
    }
}
