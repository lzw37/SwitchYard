import type { AxiosInstance } from 'axios'

export interface ProjectAccessSource {
    id?: string
    owner?: string
    ownerName?: string
    ownerDisplayName?: string | null
    canManage?: boolean
    canDelete?: boolean
}
export interface ProjectAccessTarget {
    id: string
    owner: string
    ownerDisplayName?: string | null
    canManage: boolean
    canDelete: boolean
}
export interface ProjectMember { username: string; displayName?: string | null }
export interface ProjectOwnerUpdate { project: ProjectAccessTarget; data: unknown }
export interface ProjectAccessApi {
    members(id: string): Promise<ProjectMember[]>
    add(id: string, username: string): Promise<ProjectMember[]>
    remove(id: string, username: string): Promise<ProjectMember[]>
    owner(id: string, username: string): Promise<ProjectOwnerUpdate>
}

export function userLabel(username: string, displayName?: string | null) {
    return displayName?.trim() ? `${displayName.trim()}（${username}）` : username
}
export function accessTarget(source: ProjectAccessSource | null | undefined, auth: { username: string; isAdmin?: boolean }): ProjectAccessTarget | null {
    if (!source?.id) return null
    const owner = source.ownerName ?? source.owner ?? ''
    const owns = auth.isAdmin === true || !!auth.username && owner === auth.username
    const canManage = source.canManage ?? owns
    return { id: source.id, owner, ownerDisplayName: source.ownerDisplayName, canManage, canDelete: source.canDelete ?? canManage }
}

export function createProjectAccessApi(client: Pick<AxiosInstance, 'get' | 'post' | 'put' | 'delete'>, module: 'Hump' | 'SketchLayout'): ProjectAccessApi {
    const config = { skipErrorMessage: true }
    const base = (id: string) => `/SketchLayout/schemes/${encodeURIComponent(id)}`
    const members = (data: unknown): ProjectMember[] => {
        if (!Array.isArray(data) || !data.every(member => member && typeof member.username === 'string' && (member.displayName == null || typeof member.displayName === 'string'))) throw new Error('Invalid project members response')
        return data
    }
    return {
        async members(id) {
            const response = module === 'Hump'
                ? await client.get('/Hump/GetProjectMemberDetails', { ...config, params: { instanceID: id } })
                : await client.get(`${base(id)}/members`, config)
            return members(response.data)
        },
        async add(id, username) {
            const response = module === 'Hump'
                ? await client.post('/Hump/AddProjectMember', { instanceID: id, username }, config)
                : await client.post(`${base(id)}/members`, { username }, config)
            return members(response.data)
        },
        async remove(id, username) {
            const response = module === 'Hump'
                ? await client.delete('/Hump/RemoveProjectMember', { ...config, params: { instanceID: id, username } })
                : await client.delete(`${base(id)}/members`, { ...config, params: { username } })
            return members(response.data)
        },
        async owner(id, username) {
            const response = module === 'Hump'
                ? await client.put('/Hump/SetProjectOwner', { instanceID: id, username }, config)
                : await client.put(`${base(id)}/owner`, { username }, config)
            const data = response.data
            const owner = module === 'Hump' ? data?.owner : data?.ownerName
            if (!data || data.id !== id || typeof owner !== 'string' || typeof data.canManage !== 'boolean' || typeof data.canDelete !== 'boolean') throw new Error('Invalid project owner response')
            return { data, project: { id, owner, ownerDisplayName: data.ownerDisplayName, canManage: data.canManage, canDelete: data.canDelete } }
        },
    }
}
