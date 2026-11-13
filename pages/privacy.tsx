import {Fact, LegalPage} from '@/components/legal-page'
import {legal} from '@/components/legal-info'

export default function PrivacyPage() {
  return <LegalPage title="Privacy Policy">
    <p>PointHereAr (“the Service”) is operated by <Fact name="operator" /> (address: <Fact name="operatorAddress" />; “we”). This policy explains what information we handle when you use the Service, why, how long we keep it, and how you can manage it. It applies when you create an account, start a room, or join a room through an invite link.</p>

    <h2>1. In short</h2>
    <ul>
      <li>Camera video and voice are used only for the call itself. We <b>do not record or store</b> them.</li>
      <li>An account needs only a username and password. We store only a hash of the password and never see the password itself.</li>
      <li>We show no ads, use no analytics or tracking cookies, and do not sell your information.</li>
      <li>You can delete your account at any time on the account page, and your account information is removed immediately.</li>
    </ul>

    <h2>2. Information we handle</h2>
    <h3>2.1 Account information (registered users only)</h3>
    <p>Starting a room requires an account. We store your username, a password hash, the account type (user or admin), when you registered, when you last signed in, and whether the account is disabled. If an admin resets your password, we also store a hash of the temporary password, when it expires and whether it has been used. People who join a room through an invite do not need an account, and we store no account information about them.</p>

    <h3>2.2 Sign-in</h3>
    <p>After you sign in, your browser keeps a cookie named <code>ph_session</code> that keeps you signed in for 30 days. It stops working when you sign out, change your password or delete your account. The server stores only a hash of this credential and its expiry. It is required for the Service to work; we set no other cookies.</p>

    <h3>2.3 Room information</h3>
    <p>While a room is open, the server keeps in memory the room code, the host’s username, each participant’s display name (signed-in users show their username; guest viewers show the name they type, marked “(guest)”, or a number such as “Viewer 2” if they leave it blank), whether they are online, whether they have been allowed in, and who is currently marking. This is not written to a database and is deleted when the room ends or the service restarts. Other people in the room can see the member list and these states.</p>
    <p>So that a short network drop can rejoin the room automatically, your browser keeps a reconnect credential in this tab’s session storage. The browser clears it when the tab is closed. If you join as a guest and type a name, your browser remembers it in local storage so you don’t have to type it again; clear your browser’s site data to remove it.</p>

    <h3>2.4 Camera video, voice and marks</h3>
    <p>Nothing is shared until the person filming taps “Allow sharing” for the first viewer. After that, others who open the same invite link join without being asked, and the phone shows who joined. The person filming can turn on “Ask before new viewers join” to approve each one, and can remove a viewer or end the room at any time. Only send the invite link to people you want to watch.</p>
    <ul>
      <li><b>Live video and voice</b> travel directly between browsers whenever possible. When a direct connection is not possible, they pass through a relay server; the relayed content is encrypted and the relay cannot see it.</li>
      <li><b>Sharp frames taken when the view is paused, and low-resolution previews on slow networks</b>, pass through our server to viewers who have been allowed in. The server handles them only briefly to forward them and does not store them.</li>
      <li><b>Marks</b> (arrows and lines) exist only in the memory of the filming phone’s browser and disappear when marks are cleared, the room ends or the page is closed.</li>
    </ul>
    <p>Please note: the Service does not record, but we cannot stop other people in the room from capturing what they see and hear with screenshots, screen recording or another device. Only invite people you trust.</p>

    <h3>2.5 Camera and microphone access</h3>
    <p>A page asks the browser for camera or microphone access only after you tap a button such as “Open camera” or “Join audio”. You can refuse, and you can revoke access at any time in your browser settings. Without it, the related features do not work; everything else still does.</p>

    <h3>2.6 Security information</h3>
    <p>To stop password and room-code guessing, the server counts failed attempts in memory by IP address (combined with the username for sign-in) for up to 10 minutes. The server and network providers may keep access logs (IP address, time and requested address) to troubleshoot problems and prevent attacks, for <Fact name="logRetentionDays" /> days.</p>

    <h2>3. Why we handle this information</h2>
    <ul>
      <li><b>To provide the Service</b>: accounts, sign-in, room information and forwarding of video and voice are necessary for you to use the Service.</li>
      <li><b>To keep it secure</b>: limits on failed attempts and access logs prevent abuse and attacks, which is our legitimate interest.</li>
      <li><b>With your consent</b>: sharing camera video and voice, and using the camera and microphone, always start with your own action and consent, which you can withdraw at any time.</li>
    </ul>
    <p>We do not use this information for advertising, profiling or automated decisions.</p>

    <h2>4. Who can see this information</h2>
    <ul>
      <li><b>Other people in the room</b> can see the member list and, once allowed in, see the video and hear the voice.</li>
      <li><b>Admins</b> can see the user list (username, account type, registration time, last sign-in, whether disabled) and the room list (room code, host, status, number online), and can disable accounts, reset passwords and end rooms. Admins cannot see video, hear voice or see your password.</li>
      <li><b>Our infrastructure provider</b>: the server hosting provider (Vultr), which handles data only as we instruct. Network address discovery and relaying are done by our own server.</li>
      <li><b>Third-party components used by the pages</b>: when you open the camera, the page loads the 8th Wall spatial tracking components from the jsDelivr public network. jsDelivr receives your IP address and ordinary browser request information and handles it under its own privacy policy.</li>
      <li><b>Legal requirements</b>: where the law requires it or it is necessary to protect someone’s safety, we may disclose the necessary information as permitted by law.</li>
    </ul>

    <h2>5. Where data is kept and international transfers</h2>
    <p>Our server is located in <Fact name="serverRegion" />. If you use the Service from another country or region, your information is transferred there to be processed. Where such transfers occur, we take the protective measures required by applicable law.</p>

    <h2>6. How long we keep it</h2>
    <table>
      <thead><tr><th scope="col">Information</th><th scope="col">Kept for</th></tr></thead>
      <tbody>
        <tr><td>Account information</td><td>Until you delete your account; deleted immediately afterwards</td></tr>
        <tr><td>Sign-in</td><td>Up to 30 days; ends immediately when you sign out, change your password or delete your account</td></tr>
        <tr><td>Temporary password</td><td>Valid for 24 hours and for one sign-in only</td></tr>
        <tr><td>Room information</td><td>Deleted when the room ends or the service restarts</td></tr>
        <tr><td>Video, voice and marks</td><td>Not stored</td></tr>
        <tr><td>Failed-attempt counts</td><td>Up to 10 minutes</td></tr>
        <tr><td>Access logs</td><td><Fact name="logRetentionDays" /> days</td></tr>
      </tbody>
    </table>
    <p>If the server has backups, copies in them are deleted as the backups are overwritten on their regular cycle.</p>

    <h2>7. Your rights</h2>
    <p>Depending on the law where you live, you may have the right to access the information we hold about you, have it corrected, deleted or exported, object to or restrict certain processing, withdraw consent, and complain to your local data protection authority.</p>
    <ul>
      <li><b>Change your password or delete your account</b> yourself on the <a href="/account">account page</a> after signing in. Deleting removes your account and all sign-ins and ends the rooms you started. Admin accounts must be removed by another admin.</li>
      <li><b>Other requests</b>: email <Fact name="contactEmail" />. After verifying your identity, we reply within the time the law requires (normally within 30 days).</li>
    </ul>

    <h2>8. Security</h2>
    <p>We encrypt traffic with HTTPS, store only hashes of passwords and sign-in credentials, and limit failed sign-in and room-code attempts. No system is perfectly secure; if a security incident may affect you, we will notify you and the authorities as the law requires.</p>

    <h2>9. Children</h2>
    <p>The Service is not intended for anyone under {legal.minimumAge}. If you are under {legal.minimumAge}, use it only with a parent or guardian’s consent and supervision. If we learn that an account was created by someone under {legal.minimumAge} without that consent, we will delete it.</p>

    <h2>10. Changes to this policy</h2>
    <p>When this policy changes, we update the effective date on this page. For significant changes, we give advance notice in a prominent place such as the home page.</p>

    <h2>11. Contact us</h2>
    <p>For any questions about this policy, contact <Fact name="operator" />: <Fact name="contactEmail" />.</p>
  </LegalPage>
}
