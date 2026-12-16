' Beamline main scene: a waiting screen and Roku's native (hardware-decoded)
' video player. All network work happens in StatusTask, never here, so the
' screen never freezes.

sub init()
    m.video = m.top.findNode("video")
    m.waiting = m.top.findNode("waiting")
    m.status = m.top.findNode("status")
    m.hint = m.top.findNode("hint")

    m.video.notificationInterval = 1
    m.video.observeField("state", "onVideoState")
    m.video.observeField("position", "onVideoPosition")

    m.reporter = CreateObject("roSGNode", "StatusTask")
    m.reporter.control = "RUN"

    m.sid = ""
    m.lastSent = -1

    ' Browse from the TV
    m.browse = m.top.findNode("browse")
    m.frameA = m.top.findNode("frameA")
    m.frameB = m.top.findNode("frameB")
    m.pageTitle = m.top.findNode("pageTitle")
    m.videoChip = m.top.findNode("videoChip")
    m.toast = m.top.findNode("toast")
    m.browsing = false
    m.textTarget = "field"
    m.browser = CreateObject("roSGNode", "BrowseTask")
    m.browser.observeField("frameUri", "onFrame")
    m.browser.observeField("state", "onBrowseState")
    m.browser.observeField("reply", "onBrowseReply")
    m.browser.control = "RUN"
    m.frameA.observeField("loadStatus", "onFrameLoaded")
    m.frameB.observeField("loadStatus", "onFrameLoaded")
    m.toastTimer = CreateObject("roSGNode", "Timer")
    m.toastTimer.duration = 3
    m.toastTimer.observeField("fire", "hideToast")
    m.top.appendChild(m.toastTimer)

    ' The last computer that sent something: lets OK start browsing.
    m.registry = CreateObject("roRegistrySection", "beamline")
    m.savedPc = ""
    if m.registry.Exists("pc") then m.savedPc = m.registry.Read("pc")

    ' Pick up videos and remote commands from the computer directly.
    m.link = CreateObject("roSGNode", "LinkTask")
    m.link.pc = m.savedPc
    m.link.observeField("command", "onLinkCommand")
    m.link.observeField("found", "onLinkFound")
    m.link.observeField("connected", "onLinkConnected")
    m.link.control = "RUN"

    di = CreateObject("roDeviceInfo")
    ips = di.GetIPAddrs()
    ip = ""
    for each k in ips
        ip = ips[k]
    end for
    m.browsePill = m.top.findNode("browsePill")
    m.hint.text = "Looking for Beamline on your computer..."
    if ip <> "" then m.top.findNode("address").text = "This TV: " + ip
    updateHint()

    setupHome()
    ' Certification: tell Roku the app is ready to use.
    m.top.signalBeacon("AppLaunchComplete")
end sub

sub onLinkCommand()
    c = m.link.command
    if c = invalid then return
    m.top.command = c
end sub

' The ready screen says whether this TV can hear Beamline on the computer.
sub onLinkConnected()
    if m.link.connected
        m.hint.text = "Play a video in Beamline and press Send to TV, or pick something below."
        loadRecent()
    else
        m.hint.text = "Open Beamline on your phone or computer on the same Wi-Fi as this TV, play a video and press Send to TV."
    end if
    showConnection(m.link.connected)
end sub

sub onLinkFound()
    if m.link.found <> invalid and m.link.found <> "" then rememberPc(m.link.found)
end sub

sub onCommand()
    c = m.top.command
    if c = invalid or c.cmd = invalid then return
    cmd = c.cmd
    if c.pc <> invalid and c.pc <> "" then rememberPc(c.pc)
    if c.mode <> invalid and c.mode = "browse" then cmd = "browse"

    if cmd = "together" or cmd = "together-msg"
        onTogetherCommand(c)
        return
    end if

    if cmd = "browse"
        if c.pc <> invalid and c.pc <> ""
            startBrowse(c.pc)
        else if m.savedPc <> ""
            startBrowse(m.savedPc)
        end if
        return
    end if

    if cmd = "load"
        if c.url = invalid and c.contentId <> invalid
            ' A deep link with no stream (for example from Roku search or
            ' certification testing): Beamline content comes from the PC,
            ' so show the ready screen.
            m.status.text = "Ready for your phone or computer"
            return
        end if
        loadVideo(c)
    else if cmd = "play"
        m.video.control = "resume"
    else if cmd = "pause"
        m.video.control = "pause"
    else if cmd = "toggle"
        if m.video.state = "playing" then m.video.control = "pause" else m.video.control = "resume"
    else if cmd = "seek"
        if c.pos <> invalid then m.video.seek = Val(c.pos)
    else if cmd = "skip"
        if c.by <> invalid then m.video.seek = m.video.position + Val(c.by)
    else if cmd = "audio"
        if c.track <> invalid then m.video.audioTrack = c.track
    else if cmd = "captions"
        if c.on <> invalid and c.on = "1" then m.video.globalCaptionMode = "On" else m.video.globalCaptionMode = "Off"
    else if cmd = "stop"
        stopVideo("Ready for your phone or computer")
    end if
end sub

sub loadVideo(c as Object)
    if c.url = invalid or c.url = "" then return
    if c.sid <> invalid and c.sid = m.sid and m.video.visible then return

    if c.cb <> invalid then m.reporter.callback = c.cb
    if c.sid <> invalid then m.sid = c.sid

    content = CreateObject("roSGNode", "ContentNode")
    content.url = c.url
    content.streamFormat = formatFor(c)
    if c.title <> invalid then content.title = c.title else content.title = "Beamline"
    if c.pos <> invalid and Val(c.pos) > 0 then content.playStart = Val(c.pos)
    if c.subs <> invalid and c.subs <> ""
        content.subtitleTracks = [{ TrackName: c.subs, Language: "eng" }]
    end if

    m.status.text = "Starting " + content.title + "..."
    m.browse.visible = false
    m.browser.active = false
    hideBar()
    m.video.content = content
    m.video.visible = true
    m.waiting.visible = false
    m.together.visible = false
    m.video.setFocus(true)
    m.video.control = "play"
    report("loading", "")
end sub

function formatFor(c as Object) as String
    fmt = ""
    if c.fmt <> invalid then fmt = LCase(c.fmt)
    if fmt = "hls" or fmt = "dash" or fmt = "mp4" or fmt = "mkv" then return fmt
    if fmt = "webm" then return "mkv" ' WebM is a Matroska flavour
    u = LCase(c.url)
    if Instr(1, u, ".m3u8") > 0 then return "hls"
    if Instr(1, u, ".mpd") > 0 then return "dash"
    if Instr(1, u, ".mkv") > 0 or Instr(1, u, ".webm") > 0 then return "mkv"
    return "mp4"
end function

sub stopVideo(message as String)
    m.video.control = "stop"
    m.video.visible = false
    report("stopped", "")
    if m.browsing
        ' Back to the page you were browsing.
        m.browse.visible = true
        m.browser.active = true
        m.top.setFocus(true)
        return
    end if
    if m.together.visible
        m.tgMenu.setFocus(true)
        return
    end if
    m.waiting.visible = true
    m.status.text = message
    m.home.setFocus(true)
end sub

' ---------- Browse from the TV ----------
sub rememberPc(pc as String)
    if pc = m.savedPc then return
    m.savedPc = pc
    if m.link <> invalid and m.link.pc <> pc then m.link.pc = pc
    m.registry.Write("pc", pc)
    m.registry.Flush()
    updateHint()
    if m.api <> invalid
        m.api.base = pc
        loadRecent()
    end if
end sub

sub updateHint()
    m.browsePill.visible = (m.savedPc <> "")
end sub

sub startBrowse(pc as String)
    rememberPc(pc)
    m.browsing = true
    m.waiting.visible = false
    m.together.visible = false
    m.video.visible = false
    m.browse.visible = true
    m.browser.base = pc
    m.browser.active = true
    m.top.setFocus(true)
end sub

sub stopBrowse()
    m.browsing = false
    m.browser.active = false
    m.browse.visible = false
    m.waiting.visible = true
    m.status.text = "Ready for your phone or computer"
    m.home.setFocus(true)
end sub

sub onFrame()
    ' Load into the hidden picture; swap when it is ready (no flicker).
    if m.frameA.visible then m.frameB.uri = m.browser.frameUri else m.frameA.uri = m.browser.frameUri
end sub

sub onFrameLoaded(event as Object)
    if event.getData() <> "ready" then return
    p = event.getRoSGNode()
    if p.isSameNode(m.frameA)
        m.frameA.visible = true
        m.frameB.visible = false
    else
        m.frameB.visible = true
        m.frameA.visible = false
    end if
end sub

sub onBrowseState()
    s = m.browser.state
    if s = invalid then return
    if s.error <> invalid
        showToast(s.error)
        return
    end if
    title = "Beamline"
    if s.title <> invalid and s.title <> "" then title = s.title
    m.pageTitle.text = title
    if s.video <> invalid then m.videoChip.text = "Press Play to watch on TV" else m.videoChip.text = ""
end sub

sub onBrowseReply()
    r = m.browser.reply
    if r = invalid then return
    if r.exit <> invalid and r.exit = true
        stopBrowse()
    else if r.needText <> invalid and r.needText = true
        openKeyboard(r)
    else if r.message <> invalid
        showToast(r.message)
    end if
end sub

sub openKeyboard(r as Object)
    m.textTarget = "field"
    if r.target <> invalid then m.textTarget = r.target
    d = CreateObject("roSGNode", "StandardKeyboardDialog")
    d.title = "Type"
    if r.label <> invalid then d.title = r.label
    if r.value <> invalid then d.text = r.value
    d.buttons = ["Done", "Cancel"]
    d.observeField("buttonSelected", "onKeyboardButton")
    m.top.dialog = d
end sub

sub onKeyboardButton()
    d = m.top.dialog
    if d = invalid then return
    if d.buttonSelected = 0
        m.browser.text = { text: d.text, target: m.textTarget }
    end if
    d.close = true
end sub

sub showToast(message as String)
    m.toast.text = message
    m.toast.visible = true
    m.toastTimer.control = "start"
end sub

sub hideToast()
    m.toast.visible = false
end sub

sub onVideoState()
    state = m.video.state
    if state = "error"
        msg = m.video.errorMsg
        report("error", msg)
        stopVideo("This video couldn't play on the TV. Try sending it again.")
    else if state = "finished"
        report("finished", "")
        stopVideo("Finished. Ready for the next video")
    else
        report(state, "")
    end if
end sub

sub onVideoPosition()
    p = Int(m.video.position)
    if p <> m.lastSent
        m.lastSent = p
        report(m.video.state, "")
    end if
end sub

sub report(state as String, errorMsg as String)
    if m.sid = "" then return
    r = {
        sid: m.sid,
        state: state,
        position: m.video.position,
        duration: m.video.duration,
        error: errorMsg,
        errorCode: m.video.errorCode
    }
    seg = m.video.streamingSegment
    if seg <> invalid and seg.segBitrateBps <> invalid then r.bitrate = seg.segBitrateBps
    if m.video.videoFormat <> invalid then r.videoFormat = m.video.videoFormat
    if m.video.audioFormat <> invalid then r.audioFormat = m.video.audioFormat
    m.reporter.report = r
end sub

function onKeyEvent(key as String, press as Boolean) as Boolean
    if not press then return false
    if m.bar.visible
        if key = "back" or key = "options"
            hideBar()
            return true
        end if
        return false
    end if
    if m.together.visible and not m.video.visible and key = "back"
        closeTogether()
        return true
    end if
    if m.browsing and m.browse.visible
        if key = "options"
            m.browser.key = "search"
        else
            m.browser.key = key
        end if
        return true
    end if
    if key = "OK" and m.waiting.visible and m.savedPc <> ""
        startBrowse(m.savedPc)
        return true
    end if
    if key = "back" and m.video.visible
        stopVideo("Ready for your phone or computer")
        return true
    end if
    if key = "options" and m.video.visible and m.room.inRoom
        ' * button in a Watch Together room: reactions, chat, captions
        showBar()
        return true
    end if
    if key = "options" and m.video.visible
        ' * button: toggle captions
        if m.video.globalCaptionMode = "On" then m.video.globalCaptionMode = "Off" else m.video.globalCaptionMode = "On"
        return true
    end if
    return false
end function
