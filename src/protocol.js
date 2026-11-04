// Shared WebSocket vocabulary. Keep wire values stable when refactoring.
export const MSG = Object.freeze({
  JOINED: 'joined',
  INVITATION: 'invitation',
  PEER_ARRIVED: 'peer-arrived',
  JOIN_REQUEST: 'join-request',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  ENDED: 'ended',
  PEER_LEFT: 'peer-left',
  PING: 'ping',
  PONG: 'pong',
  ERROR: 'error',
  APPROVE: 'approve',
  REJECT: 'reject',
  END_ROOM: 'end-room',
  MEDIA_RETRY: 'media-retry',
  MEDIA_READY: 'media-ready',
  SIGNAL: 'signal',
  FREEZE_REQUEST: 'freeze-request',
  FREEZE_RESULT: 'freeze-result',
  FROZEN_FRAME: 'frozen-frame',
  FALLBACK_FRAME: 'fallback-frame',
  ANNOTATE: 'annotate',
  DRAW_STROKE: 'draw-stroke',
  UNDO: 'undo',
  ANNOTATION_RESULT: 'annotation-result',
  CLEAR: 'clear',
  STATUS: 'status',
})

export const ERR = Object.freeze({
  TOO_MANY_ATTEMPTS: 'TOO_MANY_ATTEMPTS',
  LOGIN_REQUIRED: 'LOGIN_REQUIRED',
  ROOM_NOT_FOUND: 'ROOM_NOT_FOUND',
  OWNER_ONLY: 'OWNER_ONLY',
  ROLE_TAKEN: 'ROLE_TAKEN',
  PASSWORD_CHANGE_REQUIRED: 'PASSWORD_CHANGE_REQUIRED',
  ROOM_LIMIT: 'ROOM_LIMIT',
})

export const END = Object.freeze({
  ROOM_EXPIRED: 'ROOM_EXPIRED',
  PHONE_ENDED: 'PHONE_ENDED',
  ADMIN_ENDED: 'ADMIN_ENDED',
  ACCOUNT_DELETED: 'ACCOUNT_DELETED',
})
