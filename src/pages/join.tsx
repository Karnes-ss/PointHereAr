import Head from 'next/head'
import {useRouter} from 'next/router'
import {RoomCodeForm} from '@/components/room-code-form'

export default function JoinPage() {
  const router = useRouter()
  const room = typeof router.query.room === 'string' ? router.query.room.trim().toUpperCase() : ''
  return <>
    <Head><title>Join room · PointHereAr</title><meta name="viewport" content="width=device-width,initial-scale=1" /></Head>
    <main className="startup">
      <h1>Join a room</h1>
      <p>Choose how you want to join. Your camera stays off until you choose to share it.</p>
      {router.isReady && <RoomCodeForm key={room} label="Room code" invitedRoom={room || undefined} />}
    </main>
  </>
}
