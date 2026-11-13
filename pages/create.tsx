import Head from 'next/head'

export default function CreatePage() {
  return <>
    <Head><title>Create a room · PointHereAr</title><meta name="viewport" content="width=device-width,initial-scale=1" /></Head>
    <main className="create-choice">
      <a className="brand" href="/"><span className="mark" aria-hidden="true" />PointHereAr</a>
      <h1>Create a room</h1>
      <p>Will you share your camera or watch someone else’s?</p>
      <div className="create-options">
        <a className="primary" href="/phone.html">Share my camera</a>
        <p>Use a phone. You’ll choose “Open camera” and allow camera access. Viewers see nothing until you allow sharing.</p>
        <a className="secondary" href="/expert.html?create=1">Watch & annotate</a>
        <p>Use a phone or computer to watch and point things out. Your camera stays off.</p>
      </div>
      <div className="create-choice-footer"><a href="/expert.html">My rooms</a><a href="/">Back to home</a></div>
    </main>
  </>
}
