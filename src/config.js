// ─────────────────────────────────────────────────────────────
//  Edit this file to customise text, colours and ticket types.
// ─────────────────────────────────────────────────────────────

module.exports = {
  colors: {
    // NTNUI E-Sport palette (from the logo)
    primary: 0x9d4edd, // purple
    success: 0x3ddc84, // neon green
    danger: 0xff3b5c, // neon red
    warning: 0xffd60a, // NTNUI yellow
    twitch: 0x9146ff,
    ticket: 0x9d4edd,
    support: 0xe05ad0, // support panel: tickets (website pink)
    feedback: 0x7a6fe0, // support panel: anonymous feedback (website cool accent)
    volleyball: 0xc026d3, // magenta
    muted: 0x3b2a4f,
  },

  tickets: {
    // The public support panel (2.4): one line and one button per ticket type, then anonymous feedback.
    panelTitle: 'Open a Ticket',
    panelIntro: 'Pick what fits best and fill in a short form. You get a **private channel** where you can talk with us.',
    panelFooter: 'We usually reply within 24 hours',
    feedbackTitle: 'Anonymous Feedback',
    feedbackText: 'An idea, some praise, or something that\'s wrong? The board sees your message, **not your name**.',
    feedbackNote: 'For 30 days the bot remembers who sent it, so the board can answer you through it.',
    feedbackButton: 'Write Anonymously',
    // Max open tickets one person can have at the same time (per type).
    maxOpenPerType: 1,
    // id: short, lowercase, no spaces (used in the channel name)
    // boardOnly: true → only the board role can see the ticket (staff role cannot)
    // questions: the pop-up form shown when the ticket is opened (max 5).
    //   style 'short' = one line, 'long' = paragraph. required defaults to true.
    // verifyButton: true → shows a "Verify member" button only the board can press,
    //   which gives the ticket owner the member role set in /ticketsetup config.
    // instructions: optional extra embed posted in the ticket right after it opens.
    // On the public panel: short = the line under the title, button = the button text,
    //   panelLabel = another title than label, icon = picture in assets/emojis/ (emoji is used when it's missing).
    types: [
      {
        id: 'support',
        label: 'General Support',
        emoji: '💬',
        icon: 'sup_general',
        short: 'Our events, teams, this Discord, or anything else.',
        button: 'Ask Us',
        questions: [
          { label: 'What can we help you with?', placeholder: 'Give us a short summary so the right person can help you', style: 'long' },
        ],
      },
      {
        id: 'arkaden',
        label: 'Arkaden Support',
        emoji: '🖥️',
        icon: 'sup_arkaden',
        short: 'PC password, broken gear or other questions.',
        button: 'Get Help',
        questions: [
          { label: 'What do you need help with in Arkaden?', placeholder: 'E.g. "I need the PC password" or "PC 4 won\'t start"', style: 'long' },
        ],
        verifyButton: true,
        instructions: {
          title: '🖥️ Access to the Arkaden PCs',
          description:
            'The gaming PCs in Arkaden are reserved for **paying members of NTNUI E-Sport**.\n\n' +
            '**Want the PC password?**\n' +
            'Make sure you have paid this semester\'s membership fee (kontingent) and are registered as a member on ' +
            '**[medlem.ntnui.no](https://medlem.ntnui.no)**. Then upload a screenshot of both in this channel — ' +
            'a board member will verify you and share the password with you here.\n\n' +
            'Already verified as a member? Just let us know, and we\'ll get you sorted.\n\n' +
            '**Technical problem?**\n' +
            'Tell us which PC (number/location) and what is happening. Screenshots or photos help a lot! 🔧',
          button: { label: 'Open medlem.ntnui.no', url: 'https://medlem.ntnui.no' },
        },
      },
      {
        id: 'verify',
        label: 'Membership Verification',
        emoji: '✅',
        icon: 'sup_verify',
        panelLabel: 'Membership',
        short: 'Paid your membership? Show us a screenshot and get your member role.',
        button: 'Verify Me',
        // shown instead when automatic checks are on (NTNUI_API_KEY in bot.env)
        autoShort: 'Paid your membership? Type your NTNUI phone number and name to get your member role.',
        questions: [
          { label: 'Your full name (as registered in NTNUI)', placeholder: 'Ola Nordmann', style: 'short' },
        ],
        verifyButton: true,
        instructions: {
          title: '📋 How to verify your membership',
          description:
            'To get your member role, please upload **screenshots** in this channel showing:\n\n' +
            '**1️⃣ Paid membership fee (kontingent)**\n' +
            'A screenshot showing that you have paid this semester\'s NTNUI E-Sport membership fee.\n\n' +
            '**2️⃣ Active membership on medlem.ntnui.no**\n' +
            'Log in at **[medlem.ntnui.no](https://medlem.ntnui.no)** and take a screenshot showing that you are registered as a member of **NTNUI E-Sport**.\n\n' +
            'Make sure your **name** is visible in the screenshots. Feel free to hide other personal information (e.g. card or account numbers).\n\n' +
            'A board member will check your proof and give you the member role as soon as possible. ✅',
          button: { label: 'Open medlem.ntnui.no', url: 'https://medlem.ntnui.no' },
        },
      },
      {
        // Not shown on the panel — opened by the 🚩 Report button in inhouse matches
        id: 'report',
        label: 'Inhouse Report',
        emoji: '🚩',
        hidden: true,
        inhouseStaff: true, // inhouse staff can see these too
        questions: [],
        instructions: {
          title: '🚩 Thanks for your report',
          description:
            'Inhouse staff and the board will look into this as soon as possible.\n\n' +
            '• Add any **clips or screenshots** that show what happened — they help a lot.\n' +
            '• Please keep it factual and don\'t discuss the report in public channels.\n' +
            '• Everything here is only visible to you, inhouse staff and the board.',
        },
      },
      {
        id: 'apply',
        label: 'Applications',
        emoji: '📝',
        icon: 'sup_apply',
        panelLabel: 'Join the Crew',
        short: 'Stream, help run events and more. Only the board sees it.',
        button: 'Volunteer',
        boardOnly: true,
        questions: [
          { label: 'Which role are you applying for?', placeholder: 'E.g. Streamer, Event committee, Social media…', style: 'short' },
          { label: 'Tell us a bit about yourself', placeholder: 'Name, study programme, year, games you play…', style: 'long' },
          { label: 'Why do you want this role?', placeholder: 'What motivates you, and what would you like to contribute?', style: 'long' },
          { label: 'Relevant experience (optional)', placeholder: 'Streaming, organising events, design, previous volunteering…', style: 'long', required: false },
        ],
        instructions: {
          title: '📝 Thanks for applying!',
          description:
            'We really appreciate that you want to help make NTNUI E-Sport even better. 💙\n\n' +
            '**What happens now?**\n' +
            '• The board will read your application and get back to you **in this channel**.\n' +
            '• We may ask a few follow-up questions or invite you for a short chat.\n' +
            '• Feel free to add anything else here — links to your stream, portfolio or previous work are very welcome.\n\n' +
            'Only you and the board can see this ticket.',
        },
      },
    ],
  },

  volleyball: {
    defaultTitle: 'EVOLLEY',
    // The quote line at the top of the board (can be changed per board with /volleyball edit)
    defaultNotes: 'Everyone is welcome — all skill levels! 🏐',
    defaultSpots: 12,
    // Post a new board for the next week automatically after each game
    repeatWeeklyByDefault: true,
    // Hours after the start time that the game counts as finished (and next week's board is posted)
    finishedAfterHours: 3,
    // Minutes before the game that the bot pings everyone who said "I'm in"
    remindMinutesBefore: 60,
    thumbnail: 'https://cdn.jsdelivr.net/gh/jdecked/twemoji@latest/assets/72x72/1f3d0.png',
  },

  // 📊 Weekly board digest (turn it on in /panel → Server & Posts → Weekly Digest)
  digest: {
    day: 1, // 1 = Monday … 7 = Sunday
    time: '09:00',
  },

  aktivHverdag: {
    // Defaults — all of these can be changed later with /aktivhverdag settings
    location: 'Loholt allé 81, 7049 Trondheim',
    time: '19:00',
    minPerTeam: 2,
    // When the sign-up post goes out, before the session (e.g. 7d = one week before)
    postBefore: '7d',
    // Reminders after that, before the session starts
    reminders: '3d,1h',
    // Hours after the start time that a shift counts as done
    durationHours: 3,
    // {team} and {min} are filled in automatically
    description:
      '**aktivHverdag** is part of aktivCampus — NTNUI\'s year-round offer of free, low-threshold activities ' +
      'that help students stay active and find community in their everyday student life. ' +
      'Hosting these sessions is NTNUI E-Sport\'s *dugnad*, and every team is responsible for covering its assigned evenings.\n\n' +
      '{team} is responsible for this session, and **at least {min} members** from the team must attend. ' +
      'Please let us know below whether you can make it, so the board can plan accordingly. Thank you for contributing! 💙',
  },

  inhouse: {
    // Seconds players get to press "Ready" when the queue pops
    readySeconds: 60,
    // Minutes after a result before the match channels are deleted (0.5 = 30 seconds)
    deleteChannelsAfterMinutes: 0.5, // 30 seconds
    // Custom lobby name prefix, e.g. NTNUI-12
    lobbyPrefix: 'NTNUI',
    // How many recent maps to avoid repeating
    avoidRecentMaps: 3,
    // Captain map veto: how many maps go into the veto (captains ban until 1 is left)
    vetoPoolSize: 7,
    // 💰 Win streak that puts a bounty on a player (🔥 on the queue panel, announced in the lobby)
    bountyStreak: 4,
    // 🔮 Spectators can predict the winner during the first X minutes of a match
    predictionMinutes: 8,
    // 📣 "Almost full" ping: queue at this many players for this many seconds
    almostFullAt: 8,
    almostFullAfterSeconds: 60,
    // 🏁 Scheduled queues close themselves after this many minutes with nobody queuing or playing
    autoCloseMinutes: 45,
    // How "Unranked" players are balanced (the hidden rating corrects it after a few games; staff can /inhouse adjust)
    unrankedAs: { lol: { tier: 'SILVER', div: 1 }, val: { tier: 'SILVER', div: 2 }, ow: { tier: 'SILVER', div: 1 } },
    // Leaderboard score = (wins − losses) + activityBonus × games played  (activityCap = max bonus, null = no cap)
    activityBonus: 0.25,
    activityCap: null,
    // Leaderboard: games needed to be ranked (fewer = "provisional")
    minRankedGames: 10,
    // Hidden rating that learns from results: points per game (≈100 = one division) and max total change
    learnK: 40,
    learnCap: 600,
    // Missing ready checks: this many misses within the window → short queue cooldown
    noShowLimit: 2,
    noShowWindowMinutes: 180,
    noShowCooldownMinutes: 10,
    // Teammate variety: extra balance "cost" per recent game two players spent on the same team
    duoPenalty: 35, // rating points per recent game two players were teammates (more = more variety, slightly less balance)
    duoRecency: 0.85, // how fast old games stop counting (last game 1, then 0.85, 0.72, …)
    // ⭐ Studiepoeng
    matchSP: 20, // for every inhouse played
    mvpSP: 10, // extra for the MVP(s)
    shopPrices: { color: 800, title: 500, flair: 400, hype: 100, shoutout: 150, bountyMin: 100, giftPerDay: 200 },
    // 🏁 End Season: everyone keeps this % of their Studiepoeng, plus a fresh amount
    seasonKeepPercent: 20,
    seasonFreshSP: 500,
    duoLookbackMatches: 20,
    // Weekly MVP post (Europe/Oslo time) and nightly backup hour
    mvpWeekday: 1, // Monday
    mvpHour: 12,
    backupHour: 4,
  },

  // The bot's status under its name ("Playing …"). It rotates through these every `everySeconds`.
  // type: Playing, Watching, Listening, Competing.  {live} = matches being played, {queued} = people in queue.
  // Lines with {live}/{queued} are skipped while that number is 0. Set BOT_STATUS in bot.env for one fixed text instead.
  presence: {
    everySeconds: 60,
    rotate: [
      { type: 'Playing', text: 'NTNUI E-Sport inhouses 🎮' },
      { type: 'Watching', text: '{live} live inhouse match(es) ⚔️' },
      { type: 'Watching', text: '{queued} people in queue 👀' },
      { type: 'Listening', text: '/stats · /profile · /leaderboard' },
    ],
  },

  events: {
    defaultReminders: '1d,1h,10m',
  },
};
