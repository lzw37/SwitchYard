export interface CapacityInstance {
    id: string
    name: string
    owner: string
    ownerDisplayName?: string | null
    createdDate: string
    isActive: number
    canManage?: boolean
    canDelete?: boolean
}
