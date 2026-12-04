import { configureNode } from '@tik-choco/mistseed/node'
import { mistSignalingConfig } from './mistSignaling'

export const APP = 'tc-livetail'

configureNode({ app: APP, nodeIdKey: 'tc-livetail:node-id', config: mistSignalingConfig() })

export { currentNodeId, acquireRoom, subscribeRoom, ensureNode as ensureMistNode } from '@tik-choco/mistseed/node'
