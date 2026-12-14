/**
 * Gradia UI chrome copy — one voice, one module (GRADIA-LANGUAGE-PACK).
 *
 * SCOPE (spec §8-A3, narrator vs character): these strings are the
 * NARRATOR — the UI chrome describing the agent in third person
 * ("your receptionist", "Gradia"). Anything the agent itself authors
 * (chat bubbles, outbound message previews, transcripts) is the
 * CHARACTER and speaks its eval-locked we/us voice from persona.ts —
 * never sourced from here.
 *
 * Voice rules (Language Pack §1):
 *  1. Numbers over adjectives — "Handled 12 calls", never "Great day!"
 *  2. Plain English, zero jargon — "caller", not "inbound contact".
 *  3. Report, don't perform — no exclamation marks (one exception:
 *     first-ever success moments), no emoji.
 *  4. Own errors in active voice — "We couldn't send that message."
 *  5. Every state says what to do next. No dead ends.
 *  6. The agent is "your receptionist" or "Gradia" — never "the AI"
 *     (exception: the disclosure setting, where AI-ness is the point).
 *
 * Screens migrate their chrome copy here as they're touched (Layer 1+).
 * No new hardcoded UI copy in components — same rule as no raw hex.
 */

export const STRINGS = {
  communicationPurpose: {
    guidance: "Held or edited message? Save and review its purpose before approving. Replies require a verified customer message within 48 hours.",
    marketing: "Review as marketing",
    reply: "Verify recent reply",
    reviewed: "Purpose reviewed. Consent checks still apply when you approve.",
  },
  /** Buttons: verb + object, 1–3 words. Declines get equal weight —
   *  never confirmshame. */
  actions: {
    saveChanges: "Save changes",
    addNumber: "Add number",
    addLead: "Add lead",
    approve: "Approve",
    editAndApprove: "Edit & approve",
    dismiss: "Dismiss",
    tryIt: "Try it",
    notNow: "Not now",
    dontSuggestAgain: "Don't suggest this again",
    undo: "Undo",
    retry: "Retry",
    sendNow: "Send now",
    cancel: "Cancel",
    clearFilters: "Clear filters",
    setUpForwarding: "Set up forwarding",
    fixHours: "Fix hours",
    topUp: "Top up",
  },

  /** Empty states teach, never blank (Language Pack §2). Distinguish
   *  first-use vs no-results vs all-done. */
  empty: {
    conversationsFirstUseTitle: "Your customer conversations will appear here.",
    conversationsFirstUse:
      "Texts, emails, and calls from customers land here after they write in.",
    conversationsPageEmpty: "No visible conversations on this page.",
    conversationsChoose: "Choose a conversation",
    conversationsChooseBody:
      "The list stays on the left. Opening a thread does not send, mark it read, or grant consent.",
    conversationsNoResults: "Nothing matches those filters.",
    reviewQueueEmpty:
      "Nothing needs you right now. Gradia will flag anything it's unsure about.",
    customersFirstUseTitle: "Your customers will appear here.",
    customersFirstUse:
      "People land here after a text, form, or call — or you can import them.",
    activityFirstUse:
      "Calls, drafts, and bookings show up here as they happen.",
    approvalsEmpty:
      "Nothing waiting on you. Drafts that need a yes land here first.",
  },

  /** Toasts: past-tense fact + undo where reversible. */
  toasts: {
    greetingUpdated: "Greeting updated",
    numberAdded: "Number added",
    saved: "Saved",
    couldntSave:
      "Couldn't save — check your connection. Your edits are still here.",
    approvalDropped: "Dropped. Nothing went out.",
    approvalRestored: "Restored to the queue.",
    alreadyDecided: "Already decided.",
    decisionFailed:
      "That didn't go through — check your connection. The card is back in the queue.",
  },

  /** Confidence & review — three levels ONLY, never percentages
   *  (Language Pack §3 / spec §5.4). Silent = handled, logs normally. */
  review: {
    reviewThis: "Review this",
    needsYou: "Needs you",
  },

  /** Schedule conflicts (P0-004). Warnings are icon + text, never color
   *  alone; overrides always ask for a reason — it's recorded. */
  conflicts: {
    warningTitle: "Schedule conflict",
    advisoryTitle: "Worth a look",
    unverified:
      "Availability couldn't be verified — Gradia's schedule check didn't complete. Approving re-checks first; nothing books until the schedule can be verified.",
    bookAnyway: "Book it anyway",
    moveAnyway: "Move it anyway",
    blockAnyway: "Block it anyway",
    overrideReasonLabel: "Reason (recorded with the override)",
    overrideReasonPlaceholder: "Why book over this?",
    overrideReasonRequired:
      "Give a short reason — it's recorded with the override.",
    overrideRecorded: "Booked — the override is recorded.",
    keepSlot: "Keep the slot",
    refusedAutomatic:
      "Held back — that slot is already taken. The card is waiting in Approvals.",
  },

  /** Who a voice proposal is about — read from the staged caller-identity
   *  evidence, never inferred. Icon + text; honest about legacy cards. */
  callerIdentity: {
    verified: (phone: string) =>
      `Caller ID verified: ${phone}. Staged for the number that called, not a number the caller read out.`,
    edited: (callerId: string, current: string) =>
      `Phone edited since the call: the card now says ${current}, but the call came from ${callerId}. Check who this is before approving.`,
    unrecorded:
      "This call's caller ID wasn't recorded with the proposal. Confirm who this is before approving.",
  },

  /** Shared chrome labels (narrator voice — replaces we/us chrome). */
  chrome: {
    waitingOnReceptionist: "Waiting on your receptionist",
    waitingOnYou: "Waiting on you",
    handledByReceptionist: "Handled by your receptionist",
    handledByYou: "Handled by you",
    yourReceptionist: "Your receptionist",
    receptionistReplied: "Receptionist replied",
    callerSpokeLast: "Caller spoke last",
    unknownCaller: "Unknown caller",
    noCallsYetTitle: "No calls yet.",
    nothingLoggedTitle: "Nothing logged yet.",
  },

  /** Page-level chrome for the A4 shell. */
  pages: {
    home: {
      /* Operating Home (approved Agentic OS screen). Every number names its
         record source; a failed read is written out, never shown as zero. */
      title: "Home",
      viewActivity: "View activity",
      reviewApprovals: "Review approvals",
      unavailable: "Unavailable",
      unavailableBody: "This could not be read. Refresh before relying on it.",
      summary: (day: string, jobs: string, needs: string) => `${day} · ${jobs} · ${needs}`,
      jobsScheduled: (n: number) => `${n} ${n === 1 ? "job" : "jobs"} scheduled`,
      jobsUnknown: "schedule unavailable",
      itemsNeedYou: (n: string) => (n === "1" ? "1 item needs you" : `${n} items need you`),
      itemsUnknown: "work status unavailable",
      zoneFallback: "No usable time zone could be read, so days are shown in UTC. Check the time zone in Settings.",
      metrics: {
        label: "Today and this week",
        review: "Needs your review",
        reviewClear: "Nothing waiting in this view",
        conflicts: (n: number) => `${n} scheduling ${n === 1 ? "conflict" : "conflicts"}`,
        unconfirmed: (n: number) => `${n} ${n === 1 ? "outcome" : "outcomes"} unconfirmed`,
        waiting: (n: number) => `${n} waiting for approval`,
        identity: (n: number) => `${n} to identify`,
        calls: "Calls recorded today",
        callsSource: "From call records",
        booked: "Booked this week",
        noAmount: "Not recorded",
        bookedNone: "No jobs scheduled",
        bookedJobs: (n: number) => `${n} scheduled ${n === 1 ? "job" : "jobs"}`,
        bookedPartial: (priced: number, n: number) => `${priced} of ${n} jobs have an amount`,
        bookedUnpriced: (n: number) => `${n} scheduled ${n === 1 ? "job" : "jobs"}, no amounts`,
        quotes: "Quotes awaiting reply",
        quotesNone: "No open quotes",
        quotesCount: (n: number) => `${n} marked sent`,
        quotesPartial: (priced: number, n: number) => `${priced} of ${n} have a single total`,
      },
      attention: {
        title: "Needs your attention",
        subtitle: "Nothing waiting for approval is sent or booked until you approve it.",
        emptyTitle: "Nothing is waiting in this view.",
        emptyBody: "The queue was checked. New work appears here when a source record needs a decision.",
        unavailableTitle: "Work status could not be verified.",
        unavailableBody: "Nothing is assumed clear. Refresh, or open Approvals.",
        openApprovals: "Open Approvals",
        more: (n: number) => `Show ${n} more`,
        partial: "More work exists beyond this view.",
        seeAll: "See all in Approvals",
        noDetail: "Open the record for details",
        alsoIntake: "Review intake evidence",
        /** The decision log's own sentence. Absent when nothing was logged. */
        why: "Why",
        /** What was written down with the proposal. Never a generated reason. */
        noted: "Noted",
        proposes: "Gradia proposes",
        nextStep: "Next step",
        /** The change that would happen, said before anyone approves it. */
        proposal: {
          update_customer: "Apply the record change shown. Nothing is sent.",
          resolve_customer: "Match this person to one record. Nothing is sent.",
          record_interaction: "Save this as reported history. Nothing is sent.",
          create_lead: "Save this person as a lead. Nothing is sent.",
          add_note: "Save the note. Nothing is sent.",
          book_appointment: "Put this booking on the calendar.",
          reschedule_appointment: "Move the booking to the requested time.",
          cancel_appointment: "Remove the booking from the calendar.",
          send_sms: "Send the drafted text once you have read it.",
          send_email: "Send the drafted email once you have read it.",
          create_quote: "Draft a quote from your menu. Nothing is sent.",
        },
        proposalQuote: (services: string) => `Draft a quote for ${services}, priced from your menu. Nothing is sent.`,
        next: {
          unconfirmed: "Check the evidence first. Do not send it again.",
          conflict: "Pick another time, or record why you are booking over it.",
          unchecked: "Check the calendar. Approving checks it again.",
          identity: "Match the submitted details to a customer.",
        },
        review: "Review",
        reviewDraft: "Review draft",
        resolve: "Resolve",
        check: "Check outcome",
        open: "Open",
        identityTitle: "Incoming details need a customer match",
        identityDetail: "Submitted details are unverified",
        conflictTitle: "Requested time conflicts with another job",
        uncheckedTitle: "Booking proposed, availability not fully checked",
        approvalTitle: {
          update_customer: "Customer edit ready for approval",
          resolve_customer: "Customer match ready for approval",
          record_interaction: "Reported history ready for approval",
          create_lead: "New lead ready for approval",
          add_note: "Note ready for approval",
          book_appointment: "Booking ready for approval",
          reschedule_appointment: "Reschedule ready for approval",
          cancel_appointment: "Cancellation ready for approval",
          send_sms: "Text draft ready",
          send_email: "Email draft ready",
          create_quote: "Draft quote ready for approval",
        },
        unconfirmedTitle: {
          update_customer: "Customer edit, result not confirmed",
          resolve_customer: "Customer match, result not confirmed",
          record_interaction: "Reported history, result not confirmed",
          create_lead: "New lead, result not confirmed",
          add_note: "Note, result not confirmed",
          book_appointment: "Booking, result not confirmed",
          reschedule_appointment: "Reschedule, result not confirmed",
          cancel_appointment: "Cancellation, result not confirmed",
          send_sms: "Text, delivery not confirmed",
          send_email: "Email, delivery not confirmed",
          create_quote: "Draft quote, result not confirmed",
        },
        badge: {
          unconfirmed: "Unconfirmed",
          conflict: "Conflict",
          unchecked: "Not checked",
          edit: "Edit requested",
          approval: "Approval",
          identity: "Identity",
        },
      },
      today: {
        title: "Today",
        none: "No jobs scheduled today.",
        summary: (total: number, open: number) =>
          `${total} scheduled ${total === 1 ? "job" : "jobs"}. Showing ${open} still open.`,
        allDone: (total: number) =>
          `${total} scheduled ${total === 1 ? "job" : "jobs"}. None still open.`,
        unavailableTitle: "Today's schedule could not be read.",
        unavailableBody: "This does not mean the day is empty. Refresh, or open Calendar.",
        calendar: "Open Calendar",
        noCustomer: "No customer linked",
        noService: "Service not recorded",
        status: {
          booked: "Booked",
          confirmed: "Confirmed",
          checked_in: "Checked in",
          in_progress: "In progress",
          on_hold: "On hold",
          completed: "Completed",
          paid: "Completed",
          closed: "Closed",
        },
      },
      agent: {
        title: "Gradia Agent",
        subtitle: "Drafts and prepares work for your decision.",
        calls: {
          on: "Calls switched on",
          on_incomplete: "Calls on, setup incomplete",
          off: "Calls switched off",
          unknown: "Call setup not verified",
        },
        practice: "Practice mode on",
        permissionLabel: "Permission",
        permission: {
          approval_required: "Customer actions need approval",
          some_automatic: "Some actions run without asking. Bookings and quotes need approval",
          unknown: "Could not be fully checked",
        },
        waitingLabel: "Waiting",
        waitingNone: "Nothing in this view",
        waitingApprovals: (n: number) => `${n} ${n === 1 ? "proposal" : "proposals"}`,
        waitingIdentity: (n: number) => `${n} to identify`,
        waitingUnconfirmed: (n: number) => `${n} unconfirmed`,
        lastLabel: "Last activity",
        lastNone: "Nothing logged yet",
        note: "A switch set to on is not proof that a call connects.",
        open: "Open Gradia Agent",
      },
      money: {
        title: "Financial impact",
        subtitle: "This week, from recorded jobs and quotes.",
        booked: "Booked",
        fromCalls: "From calls",
        openQuotes: "Open quotes",
        jobs: (n: number) => `${n} ${n === 1 ? "job" : "jobs"}`,
        ofThose: (n: number) => `${n} of those jobs`,
        noneLinked: "No job is linked to a call",
        notCounted: "Not counted as booked",
        amountUnknown: "Amount not recorded",
        note: "Booked is scheduled value, not money collected.",
        partial: "Totals cover only jobs and quotes with a recorded amount.",
      },
      channels: {
        title: "Channels",
        subtitle: "Setup checks, not delivery confirmation.",
        openSetup: "Open Setup",
        unavailable: "Channel checks could not be read.",
        details: "What each status means",
        names: { calls: "Calls", texting: "Texting", email: "Email", meta: "Lead ads" },
      },
      recent: {
        title: "Recent activity",
        subtitle: "The newest records, from what was stored.",
        empty: "Nothing logged yet.",
        incomplete: "Some activity could not be read. This list may be missing entries.",
        seeAll: "See all activity",
      },
      receiptEyebrow: "This week",
      receiptTitle: "What your receptionist got done",
      receiptSubtitle:
        "A running receipt of the work caught and handled for you — counted conservatively, traced to your own records.",
      kpisEyebrow: "Today",
      kpiCalls: "Calls handled",
      kpiLeads: "Leads captured",
      kpiBooked: "Appointments booked",
      kpiNeedsReview: "Needs your review",
      nothingNeedsReview: "Nothing needs your review.",
      channelsConnected: (live: number, total: number) =>
        `${live} of ${total} channels connected`,
      bookedEyebrow: "On the books",
      bookedTitle: "Today's appointments",
      bookedEmpty: "Nothing on the books today.",
      bookedViewAll: "Full schedule",
      activityEyebrow: "Recent activity",
      activityTitle: "What just happened",
      activityViewAll: "See all activity",
      /** PERF-001: Home shows the newest few leads and links to the rest. */
      leadFeedSeeAll: (total: number) => `See all ${total} in Customers`,
    },
    /** Setup readiness: configured, test-ready and live are separate claims. */
    setup: {
      title: "Get your shop ready",
      summaryUnknown: (n: number) => `${n} could not be checked.`,
      progressLabel: "Setup details progress",
      progressValue: (done: number, total: number) => `${done} of ${total} steps complete`,
      groupComplete: (done: number, total: number) => `${done} of ${total} complete`,
      holdTitle: "What is holding this up",
      openSettings: "Open Settings",
      unavailableTitle: "Setup status could not be read.",
      unavailableBody: "Nothing is assumed ready or missing. Refresh to check again.",
      unknownHold: "This could not be read just now. Nothing is assumed ready or missing.",
      unavailableHold: "This is not available in this workspace yet. There is nothing for you to fix.",
      groups: { basics: "Shop basics", connections: "Connections", proof: "Phone receptionist" },
      steps: {
        profile: "Shop profile",
        hours_services: "Hours and services",
        greeting: "Greeting and tone",
        starting_point: "Starting point",
        phone_number: "Phone number",
        calendar: "Calendar",
        texting: "Text messaging",
        test_call: "Make a test call",
        go_live: "Review and go live",
      },
      badge: {
        complete: "Complete",
        in_review: "In review",
        test_ready: "Ready to test",
        needs_you: "Needs you",
        attention: "Needs attention",
        not_started: "Not started",
        locked: "Locked",
        unavailable: "Unavailable",
        unknown: "Not checked",
      },
      badgeOnFile: "Configured",
      badgeApproved: "Approved",
      badgePlaced: "Placed",
      badgeNotRun: "Not run",
      badgeSwitchedOn: "Switched on",
      badgeYourReview: "Your review",
      channelState: {
        unavailable: "Unavailable",
        not_set_up: "Not set up",
        in_progress: "In review",
        action_needed: "Needs you",
        limited: "Limited",
        ready_to_test: "Ready to test",
        ready: "Setup checks passed",
      },
      profile: {
        done: "Name, location and confirmed time zone on file",
        missing: (list: string) => `Missing: ${list}`,
        name: "shop name",
        location: "location",
        timeZone: "confirmed time zone",
        hold: "Gradia uses these for booking times and quiet hours.",
        timeZoneAction: "Confirm time zone",
        action: "Edit shop profile",
      },
      hours: {
        done: (n: number) => `Hours saved and ${n} active ${n === 1 ? "service" : "services"} on the menu`,
        none: "No hours or services saved yet",
        noServices: "Hours saved, no active services yet",
        noHours: (n: number) => `${n} active ${n === 1 ? "service" : "services"}, hours not saved yet`,
        unknown: "The service menu could not be read",
        hold: "Quotes use your service menu. Calendar capacity uses your saved hours.",
        hoursAction: "Set hours",
        servicesAction: "Open service menu",
      },
      greeting: {
        done: "Greeting and tone saved",
        none: "No greeting or tone saved yet",
        noTone: "Greeting saved, tone not chosen",
        noGreeting: "Tone chosen, greeting not written",
        hold: "Your receptionist opens calls with this greeting.",
        action: "Edit greeting",
      },
      startingPoint: {
        done: (revision: number) => `Starting measures saved, revision ${revision}`,
        draft: "Draft saved, not submitted",
        none: "Starting measures not recorded yet",
        unknown: "Starting point status could not be read",
        hold: "Without a starting point, later change cannot be measured. It grants Gradia no permission.",
        action: "Open Starting point",
      },
      phone: {
        done: "A number is saved for this shop",
        none: "No number saved for this shop",
        unavailable: "Numbers are not available in this workspace yet",
        hold: "Calls and texts both need a business number.",
        action: "Choose a number",
      },
      calendar: {
        done: "Account connected. Reading availability is not verified here",
        none: "No calendar account connected",
        unavailable: "Calendar is not available in this workspace yet",
        hold: "Gradia cannot check a time against a calendar it is not connected to.",
        action: "Connect calendar",
      },
      texting: {
        done: "Carrier registration approved and recently verified",
        review: "Registration has not been approved",
        overdue: "Approval has not been confirmed recently",
        ownerWord: "Confirmed by you, not verified by Gradia",
        needed: "Registration is not complete",
        none: "Texting is not set up",
        unavailable: "Texting is not available in this workspace yet",
        unknown: "Registration status could not be read",
        action: "View registration details",
      },
      test: {
        title: "Test",
        subtitle: "A real call to your own phone.",
        state: { ready: "Ready to test", not_ready: "Not ready to test", unknown: "Not checked" },
        callsLabel: "Calls",
        calls: "Rings your confirmed phone, nobody else",
        messagesLabel: "Messages",
        messages: "Your approval settings still apply",
        calendarLabel: "Calendar",
        calendar: "A booking waits for your approval",
        missingLabel: "Missing",
        lastLabel: "Last run",
        note: "Minutes and call limits are checked again when you place the call.",
        open: "Open test call",
        action: "Open test call",
        placed: (date: string) => `Call placed ${date}. The result is not recorded`,
        never: "Not run yet",
        readyDetail: "Place a call, then review its record",
        readyHold: "Gradia calls your confirmed phone. A placed call does not turn anything live.",
        unknownDetail: "Test readiness could not be checked",
        notReadyDetail: "Available after the pieces it needs are in place",
        needs: (list: string) => `A test call still needs: ${list}.`,
        missing: {
          deployment: "calls in this workspace",
          number: "a Gradia number connected for calls",
          assistant: "a saved, up-to-date receptionist",
          addon: "an active plan with Voice",
          phone: "a confirmed phone on your account",
        },
      },
      live: {
        title: "Live",
        subtitle: "Real customers and real records.",
        state: {
          on: "Calls switched on",
          on_incomplete: "Calls on, setup incomplete",
          off: "Calls not live",
          unknown: "Call setup not verified",
        },
        callsLabel: "Calls",
        callsOn: "Switched on. Setup checks passed",
        callsIncomplete: "Switched on, but a setup check fails",
        callsUnknown: "Switched on. Setup checks could not be read",
        callsOff: "Switched off",
        callsWaiting: "Waiting on test call",
        messagesLabel: "Messages",
        messagesUnknown: "Could not be checked",
        messages: {
          unavailable: "Not available in this workspace",
          not_set_up: "Waiting on a number",
          in_progress: "Waiting on registration",
          action_needed: "Waiting on registration",
          limited: "Waiting on a test",
          ready_to_test: "Waiting on a test",
          ready: "Registration approved. Delivery is not proven here",
        },
        bookingsLabel: "Bookings",
        bookings: "Owner approval required",
        note: "A connected account is not proof that a channel is ready.",
        action: "Open call controls",
        onDetail: "The call switch is on and its setup checks pass",
        incompleteDetail: "The call switch is on, but a setup check fails",
        unknownDetail: "Call setup could not be checked",
        unavailableDetail: "Calls are not available in this workspace yet",
        readyDetail: "Every call check passes. Calls stay off until you turn them on",
        readyHold: "Review the greeting, hours and test call, then use the call switch in Settings.",
        lockedDetail: "Available after every required check passes",
      },
      optionalTitle: "Other channels",
      optionalSubtitle: "Optional. Not counted in the steps above.",
      optionalUnknown: "Status could not be read.",
      optionalManage: (name: string) => `Manage ${name.toLowerCase()}`,
      optional: { email: "Email", meta: "Lead ads" },
      checklistTitle: "Setup details",
      checklistSummary: (done: number, total: number) =>
        `${done} of ${total} on record. Channels and the phone receptionist switch on separately and do not block your first lead.`,
      /** The owner's path: set up -> configure -> test -> activate -> prove one real lead. */
      journey: {
        title: "Your path to a first lead",
        subtitle: "Each step is checked against what Gradia has on record. Nothing here sends, activates or changes a setting.",
        summary: (n: number, total: number, title: string) => `Step ${n} of ${total}: ${title.toLowerCase()}.`,
        summaryDone: "Your first lead workflow is proven on record.",
        summaryUnknown: "Part of your progress could not be read. Nothing is assumed done.",
        listLabel: "Steps to a first lead",
        stepLabel: (n: number) => `Step ${n}`,
        unknownBody: "This could not be read just now. Nothing is assumed done or missing.",
        ownerOnly: "Only the workspace owner can configure, test or activate the Gradia Agent.",
        openAgents: "Open Gradia Agents",
        checkAgain: "Check again",
        doneAction: "Open Home",
        stages: {
          shop: "Set up your shop",
          configure: "Configure your Gradia Agent",
          test: "Test it",
          activate: "Activate it",
          prove: "Prove your first lead",
        },
        badge: { done: "Done", needs_you: "Next", attention: "Needs attention", not_yet: "Not yet", unknown: "Not checked" },
        shop: {
          done: "Profile, hours, services and starting point on file",
          missing: (list: string) => `Still to do: ${list}`,
          unknown: "Part of your shop setup could not be read",
          body: "Quotes use your menu and hours. Your starting point is what later results are measured against.",
        },
        configure: {
          none: "No Gradia Agent yet",
          noRevision: (name: string) => `${name} has no saved definition yet`,
          done: (name: string, revision: number) => `${name}, revision ${revision} saved`,
          unknown: "Your Gradia Agents could not be read",
          body: "Describe the job, choose what it may read and do, and set its limits. Saving runs nothing and charges nothing.",
          create: "Create your Gradia Agent",
          continue: "Continue building",
        },
        test: {
          waiting: "Available after a definition is saved",
          untested: (revision: number) => `Revision ${revision} has not been tested`,
          failed: (revision: number) => `Revision ${revision} did not pass its last test`,
          done: (revision: number) => `Revision ${revision} passed Gradia's safety and quality checks`,
          activeDone: (revision: number) => `Active revision ${revision} passed its test before activation`,
          unknown: "Test results could not be read",
          body: "Gradia tests the saved revision against sample conversations. A test sends nothing to customers.",
          failedBody: "Read what did not pass, change the definition, save it and test again.",
          action: (revision: number) => `Test revision ${revision}`,
          review: "Review the test",
        },
        activate: {
          waiting: "Available after a passing test",
          ready: (revision: number) => `Revision ${revision} is tested and not active`,
          done: (revision: number) => `Revision ${revision} is active`,
          paused: "Paused. Nothing runs until it is activated again",
          blocked: "Blocked. Nothing runs until the hold is cleared",
          body: "Nothing runs until you activate it. Gradia re-checks the tested revision, your rules and your plan first, and customer-facing work still waits for your approval.",
          heldBody: "Open the agent to see why it stopped and what clears it.",
          action: "Review and activate",
          openAgent: "Open the agent",
        },
        prove: {
          done: "An approved next step for a real lead has a recorded result",
          noLead: "No real lead on file yet",
          noResult: "A real lead is on file. No approved next step with a recorded result is linked to it yet",
          waiting: (n: number) => `A real lead is on file. ${n} ${n === 1 ? "proposal waits" : "proposals wait"} for your decision`,
          unknown: "Leads and approvals could not be fully checked",
          noLeadBody: "Add a lead you are really working, or let one arrive. Demo records do not count.",
          waitingBody: "Review what Gradia proposed. Nothing reaches a customer until you approve it.",
          noResultBody:
            "Proof needs one approved next step for that same lead whose result was saved: a reply, a draft quote or a booking. Filing the lead itself, or approved work for another customer, does not count.",
          note: "Approved is not delivered. Each record shows its own delivery status.",
          addLead: "Add your first lead",
          openApprovals: "Review what's waiting",
          openPipeline: "Open your pipeline",
        },
      },
    },
    customers: {
      /** PERF-001: a pipeline column past its cap says how many older cards
       *  it is not drawing — the count is real, the rows are one search away. */
      pipelineOlder: (n: number) => `${n} older — search in Customers`,
      stageFor: (name: string) => `Stage for ${name}`,
      openRecord: "Open customer record",
      draftedByGradia: "drafted by Gradia",
      /** The quote linked to a pipeline lead. A draft is priced, not sent. */
      leadQuote: {
        draftBadge: "Draft",
        draftTitle: "Draft quote, not sent",
        draftNext: "Review it, then send it from Quotes.",
        openQuotes: "Open Quotes",
        title: (status: string) => `Quote · ${status}`,
        open: "Open",
        quoteThis: "Quote this",
      },
      record: {
        waitingTitle: "Waiting on you",
        waitingReview: "Review",
        waitingUnreadable: "Open proposals for this person could not be read.",
        vehicle: "Vehicle",
        noVehicle: "No vehicle on file yet.",
        sizeUnknown: "size not set",
        quotes: "Quotes",
        quotesNone: "No quotes yet.",
        unreadable: "This could not be read. Refresh before relying on it.",
      },
    },
    /** One inquiry on its way from submitted details to work (/intake/[id]). */
    inquiry: {
      title: "Inquiry",
      subhead:
        "What they sent, who it is, and where it goes next. Reading this sends nothing and is not consent to text or call.",
      pipeline: {
        eyebrow: "Pipeline",
        unread: "Pipeline status could not be read. Refresh before relying on it.",
        filedTitle: "In your pipeline",
        filedBody: "This inquiry has a lead on your board.",
        filedReopened: "New details arrived after that. Confirm who this is again in intake review.",
        startQuote: "Start a quote",
        openQuotes: "Open Quotes",
        openPipeline: "Open pipeline",
        openIntake: "Open intake review",
        unlinkedTitle: "Confirm who this is first",
        unlinkedStatus: "Not linked",
        unlinkedBody: "An inquiry can join your pipeline once it is linked to a customer.",
        notFiledTitle: "Not in your pipeline yet",
        notFiledStatus: "Needs a decision",
        notFiledBody: "The customer is confirmed, but this inquiry has no lead on your board.",
        ownerOnly: "The owner can add it to the pipeline.",
        testOnly: "This is a test inquiry. It can't become a lead.",
        waitingTitle: "A lead from this text is waiting for your yes",
        waitingBody: "Decide on it in Approvals first, so one text never becomes two leads.",
        waitingAction: "Review the lead",
        unconfirmed: "A lead was approved for this text, but the result was never confirmed. Check the open leads here before adding another.",
        elsewhere: "The lead you approved for this text belongs to a different customer record.",
        elsewhereAction: "Open that customer",
        own: "You approved a lead for this text. Connect it so this inquiry shows where it went.",
        choose: "Where does this inquiry belong?",
        chooseNew: "A new lead",
        chooseNewHint: "Starts at New, with the submitted details in its notes.",
        chooseOpen: (details: string | null) => `Their open lead: ${details || "no vehicle noted"}`,
        chooseOpenHint: (stage: string, quoted: boolean) =>
          quoted ? `${stage} · has a quote` : stage,
        add: "Add to pipeline",
        connect: "Connect lead",
        saving: "Saving…",
        scope: "Nothing is sent. This is not consent to text or call.",
        result: {
          created: "Added to your pipeline. Nothing was sent.",
          linked: "Connected to their lead. Nothing was sent.",
          invalid: "Choose where this inquiry belongs first.",
          changed: "Something changed since you opened this. Refresh and check it again.",
          failed: "We couldn't save that. Refresh and check your access.",
          uncertain: "The result is uncertain. Refresh before trying again.",
        },
      },
      vehicle: {
        addTitle: "Add the customer's vehicle",
        addBody: "It goes on their customer record and is confirmed for this inquiry.",
        addMore: "Vehicle not listed? Add it",
        submitted: (text: string) => `They wrote: “${text}”`,
        year: "Year",
        yearInvalid: "Use a four-digit year, or leave it blank.",
        make: "Make",
        makeHint: "Required.",
        model: "Model",
        color: "Color",
        plate: "Plate",
        confirm: "I checked the submitted details, and this vehicle belongs to this customer.",
        add: "Add and confirm vehicle",
        saving: "Saving…",
        result: {
          added: "Vehicle added and confirmed. Nothing was sent.",
          invalid: "Add at least the make, then confirm the vehicle belongs to this customer.",
          duplicate: "This customer already has that vehicle. Choose it from the list, or add a plate to tell them apart.",
          changed: "Something changed since you opened this. Refresh and check it again.",
          failed: "We couldn't save that. Refresh and check your access.",
          uncertain: "The result is uncertain. Refresh before trying again.",
        },
      },
    },
    approvals: {
      eyebrow: "Approvals",
      titleAllClear: "Nothing needs your review",
      titleWaiting: "Waiting on you",
      subtitleEmpty:
        "Nothing needs your eyes right now — anything that does lands here the moment it's staged.",
      subtitleWaiting: (pending: number, edits: number) =>
        `A quick yes or no before anything leaves the shop — ${pending} pending${
          edits > 0 ? ` · ${edits} need a tweak` : ""
        }.`,
      /** Every kind of proposal. A lead or a quote is not a "reply". */
      itemsNeedReview: (n: number) =>
        n === 1 ? "1 item needs your review." : `${n} items need your review.`,
      /** PERF-001: the queue draws a page at a time; the count is exact. */
      showMore: (n: number) => `Show ${n} more`,
      callReviewLead: "Calls Gradia listened to with both people's consent are reviewed with their quoted words in",
      callReviewLink: "Call review",
      /** The approve button names what approving does. Only a message says "Send". */
      cta: {
        update_customer: "Approve edit",
        resolve_customer: "Resolve customer",
        record_interaction: "Save reported history",
        create_lead: "Save the lead",
        add_note: "Save the note",
        book_appointment: "Book it",
        reschedule_appointment: "Move the booking",
        cancel_appointment: "Cancel the booking",
        send_sms: "Send it",
        send_email: "Send it",
        create_quote: "Create draft quote",
      },
      /** What the executor just confirmed. Only a message says it was sent. */
      done: {
        update_customer: "Record updated. Nothing was sent.",
        resolve_customer: "Customer resolved. Nothing was sent.",
        record_interaction: "History saved. Nothing was sent.",
        create_lead: "Lead saved. Nothing was sent.",
        add_note: "Note saved. Nothing was sent.",
        book_appointment: "Booked. It's on the calendar.",
        reschedule_appointment: "Booking moved.",
        cancel_appointment: "Booking canceled.",
        send_sms: "Sent — it's on its way.",
        send_email: "Sent — it's on its way.",
        create_quote: "Draft quote created. Nothing was sent.",
      },
      viewResult: "View result",
      reviewDetails: "Review details",
      why: "Why",
      ifApproved: "If you approve",
      openCustomer: "Open customer record",
      noCustomer: "No record for this person yet.",
      review: {
        eyebrow: "Review proposal",
        kind: {
          update_customer: "Customer edit",
          resolve_customer: "Customer match",
          record_interaction: "Reported history",
          create_lead: "New lead",
          add_note: "Note",
          book_appointment: "Booking",
          reschedule_appointment: "Reschedule",
          cancel_appointment: "Cancellation",
          send_sms: "Text draft",
          send_email: "Email draft",
          create_quote: "Draft quote",
        },
        customer: "Customer",
        phone: "Phone",
        vehicle: "Vehicle",
        services: "Services",
        servicesNone: "None named",
        note: "Note",
        service: "Service",
        currentTime: "Current time",
        requestedTime: "Requested time",
        changeHint: "To change the details, drop this one and request a fresh proposal.",
        unverified: "The result could not be verified. Check Activity before trying again.",
      },
      /** Why approving a quote proposal that names its lead did nothing. */
      quoteLeadRefused: {
        waiting: "Save or drop the lead first. Nothing was created.",
        quoted: "This lead already has a quote. No new quote was created.",
        unreadable: "The lead could not be checked. Nothing was created.",
        notFound: "Action reference not found in this shop.",
        changed: "The lead changed while this ran. No quote was created.",
        approvalChanged: "The approval changed while this ran. No quote was created.",
      },
      /** A menu price is a preview. Approving prices the draft again from the menu. */
      quote: {
        priceToday: (size: string | null) =>
          size ? `Menu price today for ${size}. Priced again when you approve.` : "Base menu price. No vehicle size on file. Priced again when you approve.",
        pricedOnApproval: "Priced from your menu when you approve.",
        unmatched: (names: string) => `Not on your menu, so not priced: ${names}`,
        noneMatched: "None of these services are on your menu. The draft would have no prices.",
        status: {
          draft: "Draft, not sent",
          sent: "Sent",
          viewed: "Opened by the customer",
          accepted: "Accepted",
          booked: "Booked",
          declined: "Declined",
          expired: "Expired",
        },
      },
      decided: {
        eyebrow: "Decision",
        approved: "Approved",
        dropped: "Dropped",
        droppedBody: "Nothing was created or sent.",
        unconfirmed: "Approved, result not confirmed",
        unconfirmedBody: "An approval is not a result, and nothing recorded confirms this ran. Check the record before trying again.",
        resultHeading: "Result",
        resultFallback: "The result is recorded.",
        resultUnreadable: "The result could not be read. Refresh before relying on it.",
        resultGone: "The record this created is no longer on file.",
        at: (when: string) => `Decided ${when}`,
        backToQueue: "Back to the queue",
        openCalendar: "Open Calendar",
        openQuotes: "Open Quotes",
        openPipeline: "Open pipeline",
        /** Whether a draft quote is linked to the lead it was proposed for. */
        quoteLead: {
          linked: (name: string) => `Linked to the lead for ${name}`,
          notLinked: "Not linked to a lead in your pipeline.",
          reason: {
            no_reference: "The proposal did not name a lead.",
            ambiguous: "The proposal named its lead more than one way.",
            reference_not_found: "The lead proposal it named was not found.",
            lead_not_saved: "The lead was not saved.",
            lead_unconfirmed: "Saving the lead was not confirmed.",
            lead_gone: "The lead is no longer on file.",
            customer_mismatch: "The lead is not on this customer's record.",
          },
        },
        done: {
          update_customer: "Record updated",
          resolve_customer: "Customer resolved",
          record_interaction: "History saved",
          create_lead: "Lead saved",
          add_note: "Note saved",
          book_appointment: "Booked",
          reschedule_appointment: "Booking moved",
          cancel_appointment: "Booking canceled",
          send_sms: "Text approved",
          send_email: "Email approved",
          create_quote: "Draft quote created",
        },
      },
    },
    operationsBrief: {
      eyebrow: "Operations brief",
      title: "Work that needs a decision",
      subhead:
        "A read-only view of permitted work. Open the source record to review it.",
      observedLabel: "Observed",
      observedUnknown: "time unavailable",
      unavailableTitle: "Work status could not be verified.",
      unavailableBody:
        "Nothing is assumed clear. Refresh the page before acting on this view.",
      emptyTitle: "No permitted work is waiting in this view.",
      emptyBody:
        "This view was checked successfully. New work will appear after its source record is ready for review.",
      loadedWindowNote:
        "Counts describe this loaded window, not all work for the business.",
      needsReviewCount: "Needs review in this loaded window",
      unconfirmedCount: "Outcome unconfirmed in this loaded window",
      partialStatus: "Partial view",
      partialBody: "More permitted work exists beyond this view.",
      needsReviewSection: "Needs review",
      unconfirmedSection: "Outcome unconfirmed",
      itemEyebrow: "Source work",
      needsReviewTitle: "A source record needs review",
      unconfirmedTitle: "A source outcome needs evidence review",
      needsReviewStatus: "Needs review",
      unconfirmedStatus: "Outcome unconfirmed",
      itemObserved: "Observed",
      sources: {
        intake: "Review intake evidence",
        deliveryEvidence: "Open outcome evidence",
        actions: {
          update_customer: "Review customer update",
          resolve_customer: "Review customer match",
          record_interaction: "Review interaction",
          create_lead: "Review lead",
          add_note: "Review note",
          book_appointment: "Review booking",
          reschedule_appointment: "Review reschedule",
          cancel_appointment: "Review cancellation",
          send_sms: "Review text message",
          send_email: "Review email",
          create_quote: "Review quote",
        },
      },
    },
    welcome: {
      title: "Welcome to Gradia",
      named: (shopName: string) => `Welcome to Gradia, ${shopName}.`,
      hint: "You can continue whenever you're ready.",
      continue: "Continue",
      body: "Your dashboard is ready. Channels still need their own setup, and nothing sends until you approve it.",
      setUpLater: "I'll set up later",
      startConnecting: "Open Settings",
      progress: (live: number, total: number) =>
        `${live} of ${total} connected — setup is still yours to finish.`,
    },
    onboarding: {
      eyebrowStart: "A short setup",
      eyebrowResume: "Pick up where you left off",
      eyebrowFresh: "Add another business",
      headlineStart: "Your business, then what you'd like help with first.",
      headlineFresh: "Another business, same setup.",
      body: "Four short steps. You can leave and come back — your place is saved. Services and hours stay in Settings.",
      stepStatus: (current: number, total: number) => `Step ${current} of ${total}`,
      steps: {
        business: "Your business",
        startingPoint: "Starting point",
        number: "Your number",
        help: "Your help",
      },
      helpTitle: "What would you like help with first?",
      businessBlurb:
        "Name, place, and what you do. You can change this later in Settings.",
      saveAndContinue: "Save and continue",
      numberBlurb:
        "This is the number customers call and text. Carriers must approve texting. Calls can work before that approval.",
      skipNumber: "Skip number for now",
      continueToHelp: "Continue to help",
      helpBlurb:
        "Start with drafted replies, or add phone help later. Nothing sends until you approve it.",
      finish: "Finish setup",
      quoteNote:
        "Before Gradia can quote or book, add your services and working hours in Settings. Finishing setup does not activate a channel.",
      phoneOptionalTitle: "Phone help is optional.",
      phoneOptionalBody:
        "Phone answering is an optional +$29/month add-on. Review the plan and setup before turning it on.",
    },
    startingPoint: {
      eyebrow: "Starting point",
      title: "Where your shop starts today",
      intro:
        "Gradia is the AI operations system for automotive service businesses. This short assessment establishes where your shop starts, so Gradia can measure operational change honestly over time.",
      effort: "About five minutes. “I’m not sure” is always a fine answer. Gradia keeps it as unknown and never turns it into a number.",
      notAScore:
        "It is a record, not a grade or a promise. Gradia will only compare against it when a later measurement covers a comparable period and uses the same definition.",
      notAsked: "Gradia does not ask for revenue, payroll, customer lists or passwords.",
      periodNote:
        "Answer for a normal period over about the last three months. Estimates are fine. Gradia labels them as your estimates.",
      saveNote: "Your answers are saved to your workspace each time you continue, so you can leave and come back.",
      start: "Start",
      resume: "Continue where you left off",
      introDraft: "Answers you saved earlier are waiting. Pick up where you left off.",
      saveDraftForOwner: "Save draft for the owner",
      back: "Back",
      next: "Save and continue",
      review: "Review answers",
      saveLater: "Save and finish later",
      skip: "Skip for now",
      skipNote: "You can do this later from Settings or Home. Nothing else in setup depends on it.",
      continueSetup: "Continue setup",
      stepOf: (n: number, total: number) => `Page ${n} of ${total}`,
      answered: (done: number, total: number) => `${done} of ${total} questions answered`,
      notSure: "I’m not sure",
      notSureHint: "Saved as unknown. Gradia will not guess.",
      rangeToggle: "It varies. Give a range",
      singleToggle: "Give one number",
      rangeFrom: "From",
      rangeTo: "To",
      mixTotal: (total: number) => `Total so far: ${total}%`,
      mixTotalOk: "Total: 100%",
      noteCount: (n: number, max: number) => `${n} of ${max} characters`,
      optional: "Optional",
      required: "Needs an answer",
      errorSummary: (n: number) => (n === 1 ? "1 answer needs attention" : `${n} answers need attention`),
      saving: "Saving…",
      savedAt: (time: string) => `Saved to your workspace at ${time}`,
      unsaved: "Not saved yet. Changes are only on this screen.",
      nothingToSave: "Nothing has changed, so there is nothing to save.",
      saveFailed: "We couldn’t save your answers. Nothing was lost on this screen. Try again.",
      conflictTitle: "This starting point changed somewhere else",
      conflictBody:
        "Another browser, or a teammate’s draft, saved a newer version. Reload to see it. Answers you have not saved on this screen will be replaced.",
      conflictAction: "Reload the latest",
      reviewTitle: "Review your starting point",
      reviewBlurb: "Check each answer. Anything left blank is not counted as zero and not counted as unknown.",
      reviewEdit: "Change",
      reviewBlank: "Needs an answer",
      reviewMissing: (n: number) => (n === 1 ? "1 question still needs an answer or “I’m not sure”." : `${n} questions still need an answer or “I’m not sure”.`),
      submit: "Save starting point",
      submitting: "Saving…",
      submitFirst: "This records your starting point as revision 1. Gradia uses it as the comparison point for your first pilot review.",
      submitRevision: (next: number, current: number) =>
        `This saves revision ${next}. Revision ${current} stays on file and nothing is overwritten. Revision ${next} becomes the one Gradia compares against.`,
      managerNote:
        "Only the shop owner can save the starting point. Your answers are saved as a draft for the owner to review and submit.",
      managerSaved: "Draft saved for the owner.",
      managerIntro:
        "Only the shop owner can save the starting point. You can prepare the answers as a draft; the owner reviews and submits it.",
      managerUpdate: "Prepare an update draft",
      managerUpdateNote: "Only the owner can save a new revision. Your answers are kept as a draft for the owner to review.",
      managerDraftBanner: "An update draft is saved for the owner to review.",
      introDraftByManager: "A manager prepared answers for you. Review each one, then save the starting point.",
      draftBannerByManager: "A manager prepared an update draft for you to review and submit.",
      draftReview: "Review the draft",
      homeDraftByManagerBody: "A manager prepared a draft for you to review and submit.",
      homeReadyDraftBody: "An update draft is waiting for your review. The saved revision is unchanged until you submit.",
      teamLink: (shop: string) => `Prepare the starting point draft for ${shop}`,
      teamLinkNote: "The owner reviews and submits it. It grants no tools and contacts no one.",
      submitted: (revision: number) => `Starting point saved as revision ${revision}.`,
      reportEyebrow: "Starting point report",
      reportTitle: "Where your shop started",
      reportFacts: (revision: number, saved: string, version: string) => `Revision ${revision}, saved ${saved}. Question set ${version}.`,
      reportPeriod: (range: string) => `Your answers describe ${range}.`,
      replaces: (n: number) => `Replaces revision ${n}, which stays on file.`,
      ownerOnlyNote:
        "Every figure below is your own estimate or calculated from your answers. Gradia has not measured any of it yet. Connected and observed figures appear here, labelled, once Gradia has comparable evidence.",
      measuredNote: "Some figures below are measured. Each one shows its evidence label and the exact window it covers.",
      legendTitle: "What the labels mean",
      noComparison:
        "This report makes no claim about improvement, savings or revenue. A comparison appears only when a later measurement covers a comparable period and uses the same definition. Otherwise it says not comparable.",
      systemsTitle: "Tools and goals",
      goalPrimary: "Most important to improve",
      goalSecondary: "Also on your mind",
      goalNote: "Your note",
      update: "Update starting point",
      updateNote: "Updating saves a new revision. The earlier one stays on file.",
      howWorkedOut: "How this was worked out",
      draftBanner: "You have an unfinished update saved as a draft.",
      draftContinue: "Continue the draft",
      completedTitle: "Your starting point is saved",
      completedBody: (revision: number) => `Revision ${revision} is on file. You can review it or save an updated revision at any time.`,
      loadingLabel: "Loading your starting point",
      unavailableTitle: "We couldn’t load your starting point",
      unavailableBody: "This is not an empty result and nothing was changed. Try again in a moment.",
      retry: "Try again",
      forbiddenTitle: "You don’t have access to this",
      forbiddenBody:
        "Only the shop owner, or a manager the owner has delegated, can see the starting point. Ask the owner for access.",
      backHome: "Back to Home",
      homeNotStarted: "Set your starting point",
      homeNotStartedBody: "Five minutes, so Gradia can measure operational change against where you really start.",
      homeDraft: "Finish your starting point",
      homeDraftBody: "You have a saved draft. Pick it up where you left off.",
      homeReady: (revision: number) => `Starting point, revision ${revision}`,
      homeReadyBody: "Where your shop started, with the evidence behind each figure.",
      homeUnavailable: "Starting point status isn’t available right now",
      homeUnavailableBody: "Open it to try again.",
      open: "Open",
      settingsBody: "Where your shop starts today, so Gradia can measure operational change honestly over time.",
      agentsNotice: "Before you set an agent’s goals, record where your shop starts today. Pilot reviews compare against it.",
      agentsNoticeCta: "Open your starting point",
    },
    activity: {
      eyebrow: "Activity",
      title: "Everything your receptionist did",
      subtitle:
        "Calls answered, texts staged, bookings proposed — routine wins log quietly, anything unsure gets flagged.",
      filters: { needsReview: "Needs review", handled: "Handled", escalated: "Escalated", all: "All" },
      escalatedUnavailable:
        "Escalation tracking arrives with call transfers — nothing to filter yet.",
      whyLabel: "Why",
      outcome: { handled: "Handled", needsYou: "Needs you", dropped: "Dropped", unresolved: "Not confirmed" },
      viewCall: "View call",
      reviewResult: "Review what happened",
      viewResult: "View result",
    },
    call: {
      eyebrow: "Call record",
      titleFallback: "Call",
      summaryHeading: "Summary",
      transcriptHeading: "Transcript",
      actionsHeading: "From this call",
      recordingHeading: "Recording",
      noSummary:
        "No summary was captured for this call — the full transcript below is the record.",
      backToActivity: "Back to Activity",
      caller: "Caller",
      receptionist: "Receptionist",
    },
    /** Call Copilot post-call review (PR F). Chrome copy only; reason/status wording lives in the review model. */
    callReview: {
      eyebrow: "Call review",
      listTitle: "Calls to review",
      listSubhead:
        "Calls where Gradia listened with both people's consent. Nothing changes in your customer records until you approve it.",
      listEmptyTitle: "No calls to review yet",
      listEmptyBody:
        "When a call that Gradia is allowed to listen to has been prepared, it shows up here with what was heard and what Gradia proposes.",
      listErrorTitle: "Calls could not be loaded. Nothing is assumed to be clear; refresh to try again.",
      forbiddenTitle: "You don't have access to call reviews for this shop.",
      forbiddenBody: "Ask the shop owner to give your account customer access.",
      olderCalls: "Older calls",
      newerCalls: "Newer calls",
      backToList: "All calls to review",
      detailTitle: "What Gradia heard on this call",
      detailSubhead:
        "Every proposal quotes the call's own words. Nothing is saved, booked or sent until the shop owner approves it here.",
      notFoundTitle: "That call isn't in this shop",
      notFoundBody: "It may belong to another shop, or the link may be wrong.",
      detailErrorTitle: "This call could not be verified just now.",
      detailErrorBody: "Nothing is assumed. No action is offered until it loads. Refresh to try again.",
      refresh: "Refresh",
      refreshing: "Checking the call again…",
      refreshHint: "Checks consent, evidence and your records again.",
      checkedAt: "Checked",
      captureHeading: "Consent and capture",
      evidenceHeading: "Evidence and gaps",
      extractionHeading: "Extraction",
      proposalsHeading: "Proposed changes",
      proposalsEmptyTitle: "Nothing is proposed for this call",
      proposalsEmptyBody: "Either nothing new was said, or the proposals have not been prepared yet.",
      proposalsTruncated: "Showing the first 60 proposals for this evidence.",
      readOnlyNotice: "You can review this call. Only the shop owner can approve changes.",
      snippetsWithheld: "The words behind each proposal are hidden because this call's consent or evidence no longer permits showing them.",
      reviewOnlyBadge: "Review only",
      reviewOnlyNote: "Gradia can't apply this for you. Make the change yourself if you agree.",
      memoryNote: "It can't be saved or published from a call, and it never becomes a shop-wide rule.",
      heardHeading: "From the call",
      approve: "Approve",
      approving: "Approving…",
      dismiss: "Dismiss",
      dismissing: "Dismissing…",
      select: "Select",
      approveSelected: (n: number) => `Approve selected (${n})`,
      approvingSelected: "Approving in order…",
      selectionHint:
        "Selected proposals are approved one at a time in a safe order (vehicle, then customer, then everything that depends on them). It stops at the first one that doesn't go through.",
      blockedBy: (needs: string) => `Approve the ${needs} first, or dismiss it.`,
      ranNote: "Nothing is reported as done until your records confirm it.",
      resultHeading: "Result",
      unconfirmedHint: "Not confirmed. Refresh and check before trying again.",
      /** The owner's explicit "Prepare proposals" request. Every result says what did and did not happen. */
      prepare: {
        button: "Prepare proposals",
        again: "Prepare again",
        preparing: "Reading the call…",
        hint: "Gradia reads this call's saved transcript and drafts proposals that quote the call's own words. Nothing changes in your customer records, and nothing is booked or sent, until you approve it.",
        partialHint: "This transcript is partial, so proposals can only cover what was captured.",
        offNote: "Preparing proposals from calls isn't turned on yet.",
        noEvidenceNote: "There's no saved transcript for this call yet, so there's nothing to prepare from.",
        staleNote: "The transcript changed after it was saved. Gradia only prepares proposals from the current transcript.",
        notPermittedNote: "This call's consent or capture doesn't allow Gradia to read it, so nothing can be prepared.",
        unknownNote: "Gradia couldn't confirm whether this call was read, so it won't try again on its own.",
        prepared: (n: number) => `${n} proposal${n === 1 ? "" : "s"} ready for review. Nothing happens until you approve.`,
        nothingFound: "Gradia found nothing it could support with the call's own words, so there is nothing to approve.",
        alreadyPrepared: "These proposals were already prepared from this transcript. Nothing new was added.",
        reused: "Gradia reused its earlier reading of this call; the transcript was not sent again.",
        leftOut: (n: number) => `${n} left out on purpose (it looked like an instruction or sensitive data).`,
        inProgress: "Gradia is already preparing proposals from this call. Refresh in a minute to see them.",
        unknownOutcome: "Gradia couldn't confirm whether this call was read, so it won't try again on its own. No proposals were made.",
        failed: "Preparing stopped with a known error and no proposals were made. You can try again.",
        exhausted: "Gradia stopped after three failed attempts on this transcript. Nothing will be tried again automatically.",
        cacheInvalid: "Gradia's saved reading of this call failed its integrity check, so nothing was prepared.",
        denied: "This call's consent or capture doesn't allow Gradia to read it. Nothing was prepared.",
        stale: "The transcript changed after it was saved. Nothing was prepared from an out-of-date transcript.",
        unauthorized: "Your access to this shop doesn't allow preparing proposals. Nothing was prepared.",
        tooLarge: "This transcript is longer than Gradia can read in one pass. Nothing was sent.",
        noEvidence: "There's no saved transcript for this call yet, so there's nothing to prepare.",
        unknownCall: "Gradia couldn't find this call in your shop. Nothing was prepared.",
        invalid: "That request couldn't be read. Refresh and try again. Nothing was prepared.",
        off: "Preparing proposals from calls isn't turned on yet. Nothing was sent.",
        unavailable: "Gradia couldn't reach its records just now, so nothing was read or sent. Try again in a moment.",
        notFinished: "That didn't finish and its result isn't known. Refresh before trying again; Gradia won't repeat an uncertain attempt on its own.",
      },
    },
    conversations: {
      eyebrow: "Conversations",
      title: "Calls, texts, and questions",
      subtitle:
        "Customer threads on one side, straight answers about the shop on the other.",
      threadsHeading: "Threads",
      /** Honest interim copy while the thread list ships (L4): shown
       *  when the shop already HAS call/text history. */
      threadsInterim:
        "Call and text threads land here next. Until then, every conversation lives on the customer's file.",
      threadsInterimCta: "View customers",
      askHeading: "Ask Gradia",
    },
    receptionist: {
      eyebrow: "Receptionist",
      title: "What your receptionist runs",
      subtitle:
        "Answering, follow-ups, reminders — each one shows its status and stages everything for your approval.",
    },
    /* Owner commercial billing (/billing). Only the server's billing record decides
       what this says; a failed or unrecognised read is written out, never shown as
       active or as a zero amount. No vendor names or raw codes reach the owner. */
    billing: {
      eyebrow: "Billing",
      title: "Plan and billing",
      subtitle:
        "Your Founder Pilot subscription, its approved terms, and this month's product usage. Only payment records confirmed to Gradia change the status here.",
      backToDashboard: "Back to dashboard",
      testModeLabel: "Test mode",
      testModeBody: "Billing runs in the payment provider's test mode. No real card is charged.",
      statusHeading: "Subscription",
      nextStepLabel: "Next step",
      actions: {
        checkout: "Subscribe through secure checkout",
        continueCheckout: "Continue to checkout",
        retryCheckout: "Try checkout again",
        portal: "Manage card and invoices",
        checkAgain: "Check again",
        opening: "Opening…",
        checking: "Checking…",
      },
      states: {
        active: {
          label: "Active",
          title: "Founder Pilot is active",
          body: "The payment provider confirmed this subscription to Gradia. Agents can be turned on within the plan's limits.",
          next: "Update the card or download invoices in the billing portal.",
        },
        not_started: {
          label: "Not started",
          title: "No subscription yet",
          body: "Building and testing agents doesn't need a card. Billing starts when you turn on your first agent.",
          next: "Subscribe now through secure checkout, or wait until you turn on your first agent.",
        },
        checkout_open: {
          label: "Checkout open",
          title: "Checkout is waiting for you",
          body: "A secure checkout for Founder Pilot is open. Nothing is charged until you finish it there.",
          next: "Continue to checkout to finish subscribing.",
        },
        checkout_starting: {
          label: "Setting up",
          title: "Checkout is being set up",
          body: "Gradia is preparing your checkout. This usually takes a few seconds.",
          next: "Check again in a moment. Don't start a second checkout.",
        },
        awaiting_confirmation: {
          label: "Confirming",
          title: "Waiting for payment confirmation",
          body: "Checkout was finished. Gradia counts the subscription as active only after the payment provider confirms it, which can take a minute.",
          next: "Check again shortly.",
        },
        checkout_conflict: {
          label: "In progress",
          title: "A checkout request is already running",
          body: "Another checkout request for this workspace is being handled, so this one didn't start a new checkout.",
          next: "Check again in a moment.",
        },
        provider_unavailable: {
          label: "Couldn't connect",
          title: "The payment provider didn't respond",
          body: "Gradia couldn't reach the payment provider just now. Nothing was charged.",
          next: "Try checkout again in a minute.",
        },
        price_unverified: {
          label: "Paused",
          title: "Checkout is paused",
          body: "The plan's price at the payment provider didn't match the approved Founder Pilot terms, so Gradia didn't open checkout.",
          next: "Nothing to do on your side. Your Gradia contact will tell you when checkout reopens.",
        },
        past_due: {
          label: "Past due",
          title: "The last payment didn't go through",
          body: "The payment provider reports this subscription past due. New agents can't be turned on until it's paid.",
          next: "Update your card in the billing portal.",
        },
        canceled: {
          label: "Ended",
          title: "Subscription ended",
          body: "The payment provider reports this subscription canceled. New agents can't be turned on.",
          next: "See past invoices in the billing portal. To restart, contact your Gradia contact.",
        },
        incomplete: {
          label: "Incomplete",
          title: "The first payment isn't finished",
          body: "The payment provider reports this subscription's first payment as incomplete, so it isn't active.",
          next: "Finish or update payment in the billing portal.",
        },
        unconfigured: {
          label: "Not switched on",
          title: "Billing isn't switched on yet",
          body: "Checkout hasn't been switched on for this workspace's Gradia deployment, so there is nothing to pay here.",
          next: "Nothing to do now. Your Gradia contact will tell you when billing opens.",
        },
        misconfigured: {
          label: "Switched off",
          title: "Billing is switched off for safety",
          body: "Billing setup failed a safety check, so Gradia won't open checkout or the billing portal.",
          next: "Nothing to do on your side. Gradia has to fix the setup first.",
        },
        owner_required: {
          label: "Owner only",
          title: "Only the workspace owner manages billing",
          body: "Your role can't view or change this workspace's subscription.",
          next: "Ask the workspace owner.",
        },
        unavailable: {
          label: "Unavailable",
          title: "Billing couldn't be read",
          body: "Gradia couldn't read this workspace's billing record, so it isn't showing a status. That is not the same as having no subscription.",
          next: "Check again. If it keeps happening, contact your Gradia contact.",
        },
        reconciliation: {
          label: "On hold",
          title: "Billing is on hold for review",
          body: "The payment records don't line up cleanly, so Gradia is holding billing instead of guessing. Checkout won't open and new agents can't be turned on until it's resolved.",
          next: "Don't start another payment. Your Gradia contact will review it with you.",
        },
        unknown: {
          label: "Unknown",
          title: "Billing status is unknown",
          body: "Gradia got a billing answer it doesn't recognise, so it treats the subscription as not active.",
          next: "Check again. If it doesn't clear, contact your Gradia contact.",
        },
      },
      checkout: {
        invalidLink: "The checkout link couldn't be verified, so it wasn't opened.",
        requestFailed:
          "The request didn't finish, so Gradia can't tell whether a checkout was created. Check again before trying again.",
      },
      portal: {
        owner_required: "Only the workspace owner can open the billing portal.",
        no_platform_customer: "There's no billing account to manage yet. Subscribe first.",
        portal_unavailable: "The billing portal didn't open. Nothing was changed. Try again in a minute.",
        switched_off: "The billing portal is switched off for this workspace's Gradia deployment.",
        fallback: "The billing portal couldn't be opened. Nothing was changed.",
        invalidLink: "The billing portal link couldn't be verified, so it wasn't opened.",
        requestFailed: "The request didn't finish and nothing was opened. Check again before retrying.",
      },
      returnNotices: {
        success:
          "You're back from checkout. The status below changes only when the payment provider confirms payment to Gradia.",
        canceled: "You left checkout without finishing it.",
        portal:
          "You're back from the billing portal. Changes show here after the payment provider confirms them.",
      },
      terms: {
        heading: "Founder Pilot terms",
        subhead: "The approved plan this workspace subscribes to.",
        catalog: (version: string) => `Catalog ${version}`,
        monthlyPrice: "Monthly price",
        perInterval: (amount: string, interval: string) => `${amount} per ${interval}`,
        seats: "Operator seats included",
        extraSeat: "Each extra operator seat",
        extraSeatValue: (amount: string, interval: string, proration: string) =>
          `${amount} per ${interval}${proration === "daily" ? ", prorated daily" : ""}`,
        seatRule: (counted: string, excluded: string) =>
          `Counted: ${counted}. Not counted: ${excluded}.`,
        roles: {
          owner: "owners",
          manager: "managers",
          staff: "staff",
          read_only: "read-only members",
          pending_invitation: "pending invitations",
          inactive: "inactive members",
          revoked: "removed members",
        } as Record<string, string>,
        agents: "Active agents included",
        includedHeading: "Included each month",
        includedItem: (quantity: number, unit: string) => `${quantity.toLocaleString("en-US")} ${unit}s`,
        noRollover: "Included amounts reset each month and don't roll over.",
        ratesHeading: "Usage beyond what's included",
        fixedRate: (amount: string, unit: string) => `${amount} per ${unit}`,
        markupRate: (minimum: string, multiplier: string, unit: string) =>
          `${minimum} per ${unit}, or ${multiplier}× provider cost if higher`,
        highestValueOnly: "When one job could count as more than one outcome, only the highest-value one is charged.",
        cap: "Monthly usage cap",
        capValue: (defaultCap: string, maximumCap: string) =>
          `${defaultCap} by default, approved up to ${maximumCap}`,
        start: "When billing starts",
        startValue: (days: number) =>
          `${days}-day build and test period. Billing and a card start when you turn on your first agent.`,
        unverified:
          "These terms couldn't be checked against the approved price, so no price is shown. Your Gradia contact can confirm them.",
      },
      usage: {
        heading: "Product usage this month",
        subhead:
          "What Gradia has used against this workspace's in-product limits. It is a running count, not a bill, and nothing here is charged by itself.",
        unavailable: "Product usage isn't available for this workspace right now.",
      },
    },
  },

  /** Error pattern: what happened + what we did + what you can do.
   *  Compose per-surface; this is the canonical example shape. */
  /** The shop's canonical time zone (shops.timezone): onboarding, Settings, labels. */
  timeZone: {
    fieldLabel: "Time zone",
    fieldHint: "Calendar, Home, booking times and texting quiet hours use this zone.",
    commonGroup: "Common time zones",
    suggestedGroup: "From this device",
    savedGroup: "Saved for this shop",
    other: "Another time zone…",
    otherLabel: "Time zone name",
    otherHint: "Start typing a region and city, such as Europe/London.",
    suggested: (label: string) => `This device is on ${label}. Check that it is where the shop works.`,
    nowThere: (time: string) => `It is ${time} there now.`,
    settingsTitle: "Time zone",
    settingsBody: "Gradia shows every day, job and booking time in the shop's time zone, whoever is looking.",
    confirmedState: (label: string) => `${label}, confirmed`,
    unconfirmedState: (label: string) => `${label}, the default. Not confirmed yet.`,
    fallbackState: "No usable time zone is saved, so times show in UTC.",
    appointmentsNote: "Changing it moves no appointment. Each job keeps its exact time; only the clock it is shown in changes.",
    save: "Save time zone",
    confirm: "Confirm time zone",
    saving: "Saving…",
    saved: "Time zone saved.",
    unchanged: "That time zone is already saved.",
    shownIn: (label: string) => `Times in ${label}`,
    unconfirmedHint: "Not confirmed yet. Check it in Settings.",
    deviceDiffers: (label: string) => `This device is on ${label}. Times here are the shop's.`,
    errors: {
      invalid: "Choose a time zone from the list.",
      ownerOnly: "Only the shop owner can change the time zone.",
      unreadable: "Could not read the current time zone. Refresh and try again.",
      stale: "The time zone was changed somewhere else. Refresh to see it, then try again.",
      notSaved: "The time zone was not saved. Try again.",
    },
  },
  errors: {
    sendFailedPattern: (to: string) =>
      `The follow-up text to ${to} didn't send. We'll retry twice over the next 10 minutes.`,
    /** Dashboard route error boundary (P0-010) — honest, no invented excuse. */
    dashboardTitle: "This page hit an error on our side.",
    dashboardBody:
      "Your data is safe — the page just failed to load. Trying again usually fixes it; the error report is already with us.",
    dashboardRetry: "Try again",
    dashboardHome: "Back to Home",
    /** Dashboard not-found (P0-010) — stale links after the IA consolidation. */
    notFoundTitle: "That page isn't in the dashboard.",
    notFoundBody:
      "The link may be old — a few pages moved when the dashboard was reorganized. Everything still exists; start from Home.",
    notFoundHome: "Go to Home",
  },

  /** Connection truth (UX-001). Three tile states — Connected / Connect /
   *  NOT AVAILABLE. The unavailable line names what is missing in owner terms:
   *  never an env var, never a vendor, never "coming soon" for something that
   *  is a server setting rather than a roadmap item. */
  connections: {
    websiteProof: {
      disabled: "Enable this form to install and test it.",
      neverTested: "Not tested yet.",
      tested: (when: string) => `Gradia's side last passed a test ${when}.`,
      noInquiry: "No website inquiry has arrived yet.",
      lastInquiry: (when: string) => `Last website inquiry arrived ${when}.`,
      unread: "Test history could not be read. Refresh to check it.",
      open: "A test inquiry is waiting in intake review.",
      run: "Send a test inquiry",
      running: "Sending test…",
      remove: "Remove test inquiry",
      removing: "Removing…",
      scope: "The test checks Gradia's side only. Send one inquiry from your own website to check the installed form.",
      install: "Install on your website",
      installHelp: "Paste this into the page where the form should appear. It only works on the exact address above.",
      snippetLabel: "Form code",
      copy: "Copy code",
      copied: "Form code copied.",
      copyFailed: "Couldn't copy. Select the code and copy it.",
      noSnippet: "Form code is not available on this deployment.",
    },
    metaLeads: {
      title: "Facebook lead ads",
      help: "Leads from your Facebook and Instagram lead forms arrive in intake review. Gradia reads leads only: it can't change ads, post, or message anyone.",
      intro: "Connect the Facebook page your lead forms belong to. New leads land in intake review as unverified details. Filling in a form is not consent to text or call.",
      unavailable: "Facebook lead ads are not available on this deployment.",
      unread: "Connected pages could not be read. Refresh before making changes.",
      none: "No page connected.",
      connect: "Connect with Facebook",
      reconnect: "Connect or repair a page",
      status: { ready: "Receiving leads", test: "Connected, not tested", unverified: "Not confirmed by Facebook", failing: "Needs reconnecting" },
      lastLead: (when: string) => `Last lead details arrived ${when}.`,
      noLead: "No lead details have arrived yet. Send a test lead from Meta's lead ads testing tool.",
      disconnect: "Disconnect",
      disconnecting: "Disconnecting…",
      pickTitle: "Choose the page to connect",
      pickNone: "Your Facebook account has no pages Gradia can see. Connect again and select your page when Facebook asks.",
      noPermission: "You can't manage ads on this page.",
      confirm: "This page belongs to my business. Send its new leads to Gradia.",
      connectPage: "Connect page",
      connecting: "Connecting…",
      cancel: "Cancel",
      pagesFailed: "Facebook didn't return your pages. Connect with Facebook again.",
      retryHelp: "Facebook sent only a lead notification. Read the contact details to review this lead.",
      retry: "Get contact details",
      retrying: "Getting details…",
      uncertain: "The result is uncertain. Refresh before trying again.",
      callback: {
        not_configured: "Facebook lead ads are not available on this deployment.",
        state_mismatch: "That sign-in couldn't be matched to this workspace. Start again.",
        denied: "Facebook access was declined. Nothing was connected.",
        missing_params: "Facebook didn't finish the sign-in. Start again.",
        exchange_failed: "Facebook sign-in couldn't be completed. Nothing was connected.",
      },
    },
    connected: "Connected",
    notAvailable: "Not available yet",
    connect: "Connect",
    manage: "Manage",
    notAvailableReason: {
      email:
        "Email isn't set up for this workspace yet — we're finishing the connection on our side.",
      calendar:
        "Calendar comes with email, which isn't set up for this workspace yet.",
      sms:
        "Texting isn't set up for this workspace yet — we're finishing the connection on our side.",
      voice:
        "Voice isn't set up for this workspace yet — we're finishing the connection on our side.",
      crm:
        "The Jobber connection isn't set up for this workspace yet — we're finishing it on our side.",
      payments:
        "Payments aren't set up for this workspace yet — we're finishing the connection on our side.",
    },
    /** Shown in place of an identity when connected but the provider returned
     *  no display value (the founder repro shape) — truth stays "Connected". */
    identityFallback: {
      email: "Gmail",
      calendar: "Google Calendar",
      sms: "Business number",
      crm: "Jobber",
    },
  },

  /** Inline help (UX-001; reference board ADOPT §3). One or two narrator
   *  sentences per card, approval type, and builder field: what it does and
   *  what happens when you act. Numbers over adjectives, no vendor names. */
  help: {
    settings: {
      voice:
        "Answers your calls with your greeting, hours and prices. Any booking it takes waits for your approval.",
      email:
        "Reads new emails to your connected inbox and drafts a reply for each one. Nothing sends until you approve it.",
      sms:
        "Catches texts to your business number and drafts a reply. You approve before anything goes out.",
      calendar:
        "Approved bookings land on this calendar. Connecting email connects the calendar with it.",
      crm:
        "Pushes approved leads and bookings into Jobber so it stays your system of record.",
      services:
        "Your menu is the one price list. Phone quotes, text drafts and the quote builder all read from it.",
      hours:
        "Sets when a day counts as full on the Calendar and what your receptionist says about opening hours.",
      automations:
        "Follow-ups that run on a schedule. In approval mode each one stages a draft for you first.",
      knowledge:
        "Candidate facts stay inert until you review and publish an exact revision. Revoking a publication removes it from future Gradia retrieval.",
      reviews:
        "The link customers get when your receptionist asks for a review after a finished job.",
      queueForApproval:
        "Queues the reviewed question as a pending approval. Nothing sends from here — approval and send-time checks still apply.",

      websiteIntake:
        "Forms on your website send inquiries into intake review, from the exact origin you configure. Submissions are unverified text — not consent and not identity proof.",
      usage:
        "What this month's plan covers and how much of it is used, counted in texts and calls.",
      developer:
        "Tokens that let outside tools read this workspace through Gradia. Only create one if you asked for it.",
      autonomy:
        "The default for how much your receptionist acts on its own. Bookings and money always wait for you.",
      shadow:
        "Reads and drafts as usual but sends nothing. Use it while you set up.",
      demoData:
        "Removes the sample records added for demos. Real customers and history are untouched.",
      dataExport:
        "Downloads this shop's customers, vehicles, leads, appointments or conversations as CSV or JSON. Only this shop's rows — never another shop's.",
      carrier:
        "US carriers verify every business that texts. Until they approve, calls work and texting waits.",
    },
    approvals: {
      update_customer: "Approve applies the displayed record changes only if the reviewed record is still current.",
      resolve_customer: "Resolve one identity without merging records or granting consent.",
      record_interaction: "Save reported history without treating it as verified inbound evidence.",
      create_lead:
        "Approve saves this person as a lead in Customers. Nothing is sent to them.",
      add_note:
        "Approve saves this note on the customer's file. Nothing is sent.",
      book_appointment:
        "Approve puts this on your calendar and marks the lead booked.",
      reschedule_appointment:
        "Approve moves the booking to the new time on your calendar.",
      cancel_appointment: "Approve removes the booking from your calendar.",
      send_sms:
        "Approve sends this text from your business number, exactly as shown. Tweak it to change the wording first.",
      send_email:
        "Approve sends this email from your connected inbox, exactly as shown.",
      create_quote:
        "Approve creates a draft quote you can review and send. Nothing goes to the customer yet.",
    },
    builder: {
      greeting:
        "The first sentence callers hear. Keep it short; your receptionist adds the rest.",
      voice:
        "How your receptionist sounds on the phone. Use the test call to hear it.",
      tone: "How formal the wording is. It changes phrasing, not what it can do.",
      hours:
        "Said to callers who ask when you're open, and used to decide when it's after hours.",
      afterHours:
        "What happens on calls outside your hours: take a message, or just say when you reopen.",
      bookings:
        "Collect the request and stage it for your approval, or text callers a booking link instead.",
      bookingLink:
        "The link texted to callers when bookings go through your own scheduler.",
      escalation:
        "A number to transfer to when a caller asks for a person. Optional.",
      goingLive:
        "Three steps before calls are answered: save it, connect a number, hear it once yourself.",
      budget:
        "A monthly cap on answered minutes. At the cap your receptionist takes messages instead.",
    },
  },

  /** Voice test call (audit finding #6) — why a test call is or isn't available. */
  voiceTestCall: {
    needsVerifiedPhone:
      "Test calls only ring a phone you've verified on your own sign-in. No verified phone is on your account yet, so test calls are off.",
    needsVoiceAddon: "Turn on the Voice add-on in Billing to place a test call.",
    notReady: "Save the receptionist and connect your business number first.",
    stale: "Your receptionist has unsaved changes. Save it, then place the test call.",
    budgetExhausted: "This month's voice minutes are used up. Add minutes, then try again.",
    inProgress: "A test call is already ringing. Give it a minute.",
    tooSoon: "You just placed a test call. Wait a minute and try again.",
    rateLimited: "That's the limit for test calls right now. Try again later.",
    unavailable: "We couldn't check this just now, so no call was placed. Try again shortly.",
    placeFailed: "We couldn't place the test call. Try again.",
    ringing: "Ringing your verified phone now. Pick up and say hi.",
    callMe: "Call my verified phone",
    callingLabel: (masked: string) => `We call ${masked}, you meet the receptionist.`,
  },

  /** Public quote page (/q/[token]) — P0-009. The expired state is the
   *  MINIMAL honest one; a richer re-quote CTA awaits decision Q-04. */
  /** Page furniture for /privacy. The notice itself is src/lib/privacy-notice.ts. */
  privacy: {
    title: "Privacy notice",
    description: "What information the Gradia app handles, why, who receives it, and how to have it corrected or deleted.",
    updated: (date: string) => `Last updated ${date}`,
    contents: "On this page",
    link: "Privacy",
    quoteLink: "How Gradia handles this information",
    leadsLink: "How Gradia handles lead information",
  },
  quotePublic: {
    validThrough: (date: string) => `Good through ${date}.`,
    expiredNotice: (date: string) =>
      `This quote expired on ${date}. Reach out and we'll price it fresh.`,
    /** Server refusal when a response arrives past valid_until (covers the
     *  page-open-before-expiry, submit-after case). */
    expiredRefusal: "This quote has expired — reach out and we'll price it fresh.",
    invalidLink: "This quote link isn't valid.",
    alreadyDecided: "This quote can't be responded to anymore.",
    rateLimited: "Too many tries — wait a minute and try again.",
    saveFailed: "We couldn't save your response. Try again.",
  },
} as const

export type Strings = typeof STRINGS
