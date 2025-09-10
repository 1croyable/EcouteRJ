# EcouteRJ — WeChat Mini-Program for French Listening Practice

**Innovativeness (Competitive Advantage)**
EcouteRJ's core strength lies in delivering a lightweight, user-centric learning experience for French learners through WeChat—a platform they already use daily. Unlike traditional language apps like Duolingo and Memrise, which focus on gamified quizzes, this project emphasizes passive, immersive listening practice by integrating real-time podcast data from Radio France, delivering authentic and up-to-date French content daily.
Additionally, the product innovatively combines interactive vocabulary building with in-listening word capture in a minimalist floating player—a rare feature among competitors.

**Usability (User Experience)**
Deeply optimized for fragmented learning scenarios, users can seamlessly play content and look up words without interrupting their listening flow. The interface design philosophy is not about memorizing vocabulary through repetition but rather helping users understand word meanings naturally through frequent contextual lookups.
The minimalist interface enables one-tap playback and in-place vocabulary interaction, deliberately avoiding disruptive page jumps. The floating podcast player, instant word lookup, and playback window together create an intuitive and smooth experience, reducing cognitive load and promoting natural acquisition over rote memorization.

**Feasibility (Technical Implementation)**
The project is fully achievable with existing technologies:

- **Frontend**: Developed using the WeChat Mini-Program framework
- **Backend**: User management and podcast tracking via MySQL. Primary tech stack includes Node.js and Express.js. Python (Flask) is used for web scraping and potential AI models (e.g., STT, Chinese text classification). Azure APIs may handle STT if no viable local solution exists.
- **Data Source**: Real-time podcast integration via Radio France API, ensuring automatic content updates
- Features like playback control, word saving, and definition queries can be quickly implemented using WeChat's native capabilities.
- The architecture prioritizes scalability and stability (using tools like FRP) to support growing user demand.

**Value (Business Potential)**
EcouteRJ meets the urgent market need for flexible, real-world language learning by providing authentic French listening practice within WeChat's ecosystem. Potential business opportunities include:

- **Premium Features**: Future VIP subscriptions (e.g., variable playback speed, advanced vocabulary analytics)
- **Partnerships**: Collaboration with educational institutions, French learning organizations, or cultural entities
- **Scalability**: Easy adaptation to other languages or integration into broader language-learning ecosystems

**Current Status**

- First UI mockups completed in Figma; development is underway.
- A functional prototype is expected by the end of the semester, pending adjustments based on revised design requirements (which may impact the timeline).
- Second-round UI iterations are planned to refine the user experience before launch.