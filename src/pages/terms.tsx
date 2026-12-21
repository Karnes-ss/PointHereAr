import {Fact, LegalPage} from '@/components/legal-page'
import {legal} from '@/components/legal-info'

export default function TermsPage() {
  return <LegalPage title="Terms of Service">
    <p>Welcome to PointHereAr (“the Service”), operated by <Fact name="operator" /> (“we”). These terms are the agreement between you and us for using the Service. By creating an account, starting a room or joining a room through an invite link, you confirm that you have read and accept these terms and the <a href="/privacy">Privacy Policy</a>. If you do not accept them, please do not use the Service.</p>

    <h2>1. The Service</h2>
    <p>The Service lets one person film a scene with a phone browser while one or more others watch live, talk, and place arrows or draw lines on a paused view; the arrows try to stay on the real objects. Everyone only needs a browser.</p>
    <p>Please be aware of its limits:</p>
    <ul>
      <li>Spatial tracking depends on the phone and surroundings, so marks <b>may drift</b>, especially on blank walls, reflective or featureless surfaces.</li>
      <li>Video and voice quality depend on everyone’s network and may stutter, lag or drop.</li>
      <li>Rooms are kept in server memory; open rooms end when the service restarts or is maintained.</li>
    </ul>
    <p><b>The Service is a communication aid and does not replace a qualified professional on site.</b> For work involving electricity, gas, heights, medical care, vehicles or anything else that may endanger people or property, do not rely on instructions given through the Service alone; follow the relevant safety rules and call a professional when needed.</p>

    <h2>2. Accounts</h2>
    <ul>
      <li>Starting a room requires an account; joining through an invite does not.</li>
      <li>Keep your password safe; you are responsible for activity under your account. If someone else uses your account, change your password and contact us as soon as possible.</li>
      <li>If you forget your password, ask an admin to reset it. You can change your password or delete your account at any time on the <a href="/account">account page</a>.</li>
      <li>Usernames must not impersonate others or contain unlawful, insulting or misleading content.</li>
      <li>You must be at least {legal.minimumAge} years old, or use the Service with a parent or guardian’s consent and supervision.</li>
    </ul>

    <h2>3. Sharing and participants</h2>
    <ul>
      <li>Each viewer sees the video and hears the voice only after the person filming allows them in. The person filming can remove a viewer or end the room at any time.</li>
      <li>Only one viewer can mark at a time; undo only removes your own marks, and only the person filming and the room’s host can clear all marks.</li>
      <li>Only send invite links to people you trust. Anyone with the link can ask to join your room.</li>
    </ul>

    <h2>4. Acceptable use</h2>
    <p>When using the Service you must follow applicable law and must not:</p>
    <ul>
      <li>film places you are not entitled to film, or film or share other people’s images or voices without telling them and getting their consent;</li>
      <li>film or share identity documents, bank cards, passwords or other sensitive information, unless it is your own and you understand the risk;</li>
      <li>share unlawful, sexual, violent, harassing or discriminatory content, or content that infringes others’ rights;</li>
      <li>record, screenshot or publish video or voice from a room without the participants’ consent;</li>
      <li>guess room codes in bulk, get around participant or attempt limits, or interfere with or attack the Service or other users;</li>
      <li>reverse engineer the Service or its third-party components, except where the law expressly allows it;</li>
      <li>use the Service for any unlawful purpose, or resell or rent it.</li>
    </ul>

    <h2>5. Your content</h2>
    <p>Video, voice and marks you share through the Service remain yours or belong to their original owners. You give us the limited permission needed to transmit them, solely so that people in the room can see and hear them. We do not record or store this content or use it for anything else. You must make sure you are entitled to share it.</p>

    <h2>6. Intellectual property and third-party components</h2>
    <p>Rights in the Service’s software, interface and marks belong to us or their respective owners. The Service uses third-party components, including the 8th Wall spatial tracking components, which are licensed separately by their provider; your use of them is also subject to their own terms.</p>

    <h2>7. Changes, interruptions and termination</h2>
    <ul>
      <li>We may change, suspend or discontinue all or part of the Service, and will try to give advance notice in the Service.</li>
      <li>If you break these terms or the law, we may warn you, end the rooms involved or disable your account, and in serious cases report it to the authorities as permitted by law. If you think a decision is wrong, contact us to explain.</li>
      <li>You can stop using the Service and delete your account at any time.</li>
    </ul>

    <h2>8. Disclaimers and limitation of liability</h2>
    <p>The Service is provided “as is”. To the extent permitted by law, we do not guarantee that it will be uninterrupted or error-free, or that marks will be placed accurately.</p>
    <p>We are not liable for losses caused by guidance exchanged between participants, actions you take based on that guidance, breaches of these terms by you or other participants, or failures of networks, devices or third-party services, except where caused by our intent or gross negligence.</p>
    <p>Nothing in this section excludes or limits liability that cannot be excluded or limited under the law where you live, and it does not affect your statutory rights as a consumer.</p>

    <h2>9. Changes to these terms</h2>
    <p>We may update these terms and will change the effective date on this page; for significant changes, we give advance notice in a prominent place such as the home page. If you keep using the Service after a change takes effect, you accept the updated terms.</p>

    <h2>10. Governing law and disputes</h2>
    <p>These terms are governed by the laws of <Fact name="governingLaw" />. Both sides will first try to resolve any dispute arising from these terms through discussion; if that fails, it will be submitted to the competent court in <Fact name="disputeVenue" />. Any more favorable protection given to you by the law where you live is not affected.</p>

    <h2>11. Contact us</h2>
    <p><Fact name="operator" />, <Fact name="operatorAddress" />, email: <Fact name="contactEmail" />.</p>
  </LegalPage>
}
