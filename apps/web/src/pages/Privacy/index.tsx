import { StaticPageContact } from '../../components/AdminContact'
import '../../components/StaticPage.css'

export function Privacy() {
  return (
    <div class="page static-page">
      <h1>Privacy Policy</h1>
      <p>
        <em>Last updated: 2026-12-31</em>
      </p>

      <section>
        <h2>Overview</h2>
        <p>
          Aurboda is a self-hosted health data aggregation platform. Your data stays on the server you or your
          administrator control. We do not sell, share, or transfer your personal data to any third parties.
        </p>
      </section>

      <section>
        <h2>Data We Collect</h2>
        <p>Aurboda stores the health and activity data you choose to connect:</p>
        <ul>
          <li>Health metrics (heart rate, HRV, sleep, exercise, steps, weight, SpO2, etc.)</li>
          <li>Location data (GPS positions, place visits) if OwnTracks or Home Assistant is connected</li>
          <li>
            If you connect Home Assistant: its URL and the access token you give, stored on the server so it
            can fetch your phone's position history from Home Assistant
          </li>
          <li>
            If you pair an iPhone with Health Bridge: its name, when it was paired and last seen, and only
            hashes of its credential, its pairing code and the app's installation id
          </li>
          <li>Screen time and app usage if RescueTime or ActivityWatch is connected</li>
          <li>Music listening history if Last.fm is connected</li>
          <li>Calendar events if calendar feeds are connected</li>
          <li>
            Pictures you add to what you write (articles, comments, descriptions), stored without their
            metadata such as camera details or GPS position; anyone who has a picture's link can see it
          </li>
          <li>Account credentials (username, hashed password) for authentication</li>
          <li>
            Usage statistics: per day, how often you read or change data through the web app, Android app, API
            or MCP, and how much data each source sends in (counts only, no content or IP addresses), kept for
            400 days
          </li>
        </ul>
      </section>

      <section>
        <h2>How Data Is Used</h2>
        <p>Your data is used solely to provide the Aurboda service to you:</p>
        <ul>
          <li>Displaying visualizations, trends, and correlations</li>
          <li>Providing data to AI assistants via MCP when you choose to connect them</li>
          <li>Generating statistical analyses (correlations, training load, goals)</li>
        </ul>
      </section>

      <section>
        <h2>Data Sharing</h2>
        <p>
          <strong>We do not share your data with any third parties.</strong> Your data remains on the Aurboda
          server instance. The only external communication is with the data source APIs you have explicitly
          configured (Oura, Garmin, RescueTime, Last.fm, a Home Assistant server you connect, etc.) to fetch
          your own data.
        </p>
      </section>

      <section>
        <h2>Data Storage</h2>
        <p>
          All data is stored in a PostgreSQL database on the server running the Aurboda instance. Data
          retention and backups are managed by whoever administers the server.
        </p>
        <p>
          While you are signed in, your browser or the app keeps copies of the pages you open, so that it can
          show them when the server cannot be reached. They stay on your device, for at most 60 days, and are
          deleted when you sign out.
        </p>
      </section>

      <section>
        <h2>Your Rights</h2>
        <p>
          You can view, export, or delete your data at any time through the Aurboda interface, REST API, or
          MCP tools. You can delete your whole account from Settings: all of your data is removed from the
          server for good, and servers that follow you are told the account is gone.
        </p>
      </section>

      <StaticPageContact about="this policy" />
    </div>
  )
}
