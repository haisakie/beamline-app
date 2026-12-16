' The TV's home screen (Continue watching, Browse, Watch Together) and
' Watch Together on the TV. Rooms themselves run in Beamline on the
' computer; this TV shows them and sends what you pick with the remote.

sub setupHome()
    m.home = m.top.findNode("home")
    m.home.observeField("rowItemSelected", "onHomeSelected")
    m.connDot = m.top.findNode("connDot")
    m.conn = m.top.findNode("conn")
    m.together = m.top.findNode("together")
    m.tgMenu = m.top.findNode("tgMenu")
    m.tgMenu.observeField("itemSelected", "onTogetherMenu")
    m.bar = m.top.findNode("bar")
    m.barGrid = m.top.findNode("barGrid")
    m.barGrid.observeField("itemSelected", "onBarSelected")
    m.bubble = m.top.findNode("bubble")
    m.floats = m.top.findNode("floats")
    m.room = { inRoom: false, code: "", people: [], messages: [] }
    m.recent = []
    m.tgItems = []
    m.floatCount = 0
    m.REACTIONS = ["😂", "❤️", "😮", "😭", "🔥", "👏"]

    m.api = CreateObject("roSGNode", "ApiTask")
    m.api.observeField("response", "onApi")
    m.api.base = m.savedPc
    m.api.control = "RUN"

    m.bubbleTimer = CreateObject("roSGNode", "Timer")
    m.bubbleTimer.duration = 6
    m.bubbleTimer.observeField("fire", "hideBubble")
    m.top.appendChild(m.bubbleTimer)

    m.recentTimer = CreateObject("roSGNode", "Timer")
    m.recentTimer.duration = 60
    m.recentTimer.repeat = true
    m.recentTimer.observeField("fire", "loadRecent")
    m.top.appendChild(m.recentTimer)
    m.recentTimer.control = "start"

    buildBar()
    buildHome()
    showConnection(false)
    loadRecent()
    m.home.setFocus(true)
end sub

' ---------- home ----------

sub buildHome()
    root = CreateObject("roSGNode", "ContentNode")
    row = root.createChild("ContentNode")
    row.title = "Start"
    addTile(row, "action", "browse", "Browse the web", "On this TV, with the remote", "pkg:/images/ic_globe.png")
    addTile(row, "action", "together", "Watch Together", "With someone, anywhere", "pkg:/images/ic_people.png")
    addTile(row, "action", "phone", "Use your phone", "Get Beamline for Android", "pkg:/images/ic_phone.png")
    if m.recent.Count() > 0
        row2 = root.createChild("ContentNode")
        row2.title = "Continue watching"
        for each r in m.recent
            site = ""
            if r.site <> invalid then site = r.site
            pos = 0
            if r.position <> invalid then pos = r.position
            dur = 0
            if r.duration <> invalid then dur = r.duration
            line = site
            if pos > 30 then line = site + "   " + clock(pos)
            title = "Video"
            if r.title <> invalid then title = r.title
            t = addTile(row2, "recent", r.id, title, line, m.savedPc + "/thumb/" + r.id)
            if dur > 0 then t.progress = pos / dur
        end for
    end if
    m.home.content = root
end sub

function addTile(row as Object, kind as String, id as String, title as String, line as String, poster as String) as Object
    t = row.createChild("ContentNode")
    t.addFields({ kind: kind, progress: 0.0 })
    t.id = id
    t.title = title
    t.shortDescriptionLine1 = line
    t.HDPosterUrl = poster
    return t
end function

function clock(sec as Dynamic) as String
    s = Int(sec)
    h = Int(s / 3600)
    mm = Int(s / 60) mod 60
    ss = s mod 60
    if h > 0 then return h.ToStr() + ":" + pad2(mm) + ":" + pad2(ss)
    return mm.ToStr() + ":" + pad2(ss)
end function

function pad2(n as Integer) as String
    if n < 10 then return "0" + n.ToStr()
    return n.ToStr()
end function

sub showConnection(on as Boolean)
    if on
        m.connDot.uri = "pkg:/images/dot_on.png"
        m.conn.text = "Connected to Beamline on your computer"
    else
        m.connDot.uri = "pkg:/images/dot_off.png"
        m.conn.text = "Looking for Beamline on your computer"
    end if
end sub

sub loadRecent()
    if m.savedPc = "" then return
    m.api.base = m.savedPc
    m.api.request = { tag: "recent", method: "GET", path: "/recent" }
end sub

sub onHomeSelected()
    sel = m.home.rowItemSelected
    if sel = invalid then return
    item = m.home.content.getChild(sel[0]).getChild(sel[1])
    if item = invalid then return
    if item.kind = "recent"
        if not needPc() then return
        m.api.request = { tag: "resume", method: "POST", path: "/resume", body: { id: item.id } }
        showToast("Opening " + item.title + " on your computer...")
    else if item.id = "browse"
        if m.savedPc <> "" then startBrowse(m.savedPc) else needPc()
    else if item.id = "together"
        openTogether()
    else if item.id = "phone"
        d = CreateObject("roSGNode", "StandardMessageDialog")
        d.title = "Send from your phone"
        d.message = ["On your Android phone, open haisakie.github.io/beamline-web and tap Download for Android.", "In Beamline, play a video and tap Send to TV, then pick this TV."]
        d.buttons = ["OK"]
        d.observeField("buttonSelected", "closeDialog")
        m.top.dialog = d
    end if
end sub

sub closeDialog()
    if m.top.dialog <> invalid then m.top.dialog.close = true
end sub

function needPc() as Boolean
    if m.savedPc <> "" then return true
    showToast("Open Beamline on your computer first, on the same Wi-Fi as this TV.")
    return false
end function

sub onApi()
    r = m.api.response
    if r = invalid then return
    if r.tag = "recent"
        if r.ok and r.data <> invalid and r.data.items <> invalid
            m.recent = r.data.items
            buildHome()
        end if
    else if r.tag = "together"
        if r.ok and r.data <> invalid then applyRoom(r.data)
    else if r.tag = "resume" or r.tag = "act"
        if not r.ok
            msg = "Couldn't reach Beamline on your computer."
            if r.data <> invalid and r.data.error <> invalid then msg = r.data.error
            showToast(msg)
        end if
    end if
end sub

' ---------- Watch Together screen ----------

sub openTogether()
    m.waiting.visible = false
    m.together.visible = true
    renderTogether()
    m.tgMenu.setFocus(true)
    if m.savedPc <> ""
        m.api.base = m.savedPc
        m.api.request = { tag: "together", method: "GET", path: "/together" }
    end if
end sub

sub closeTogether()
    m.together.visible = false
    hideBar()
    m.waiting.visible = true
    m.home.setFocus(true)
end sub

sub applyRoom(c as Object)
    room = { inRoom: false, code: "", people: [], messages: [] }
    if c.inRoom <> invalid then room.inRoom = (c.inRoom = true)
    if c.code <> invalid then room.code = c.code
    if c.people <> invalid then room.people = c.people
    if c.messages <> invalid then room.messages = c.messages
    m.room = room
    if m.together.visible then renderTogether()
end sub

sub renderTogether()
    inRoom = m.room.inRoom
    m.top.findNode("tgIn").visible = inRoom
    m.top.findNode("tgOut").visible = not inRoom
    if inRoom
        m.top.findNode("tgCode").text = m.room.code
        names = ""
        for each p in m.room.people
            if names <> "" then names = names + ", "
            names = names + p
        end for
        if m.room.people.Count() <= 1
            m.top.findNode("tgPeople").text = "Waiting for someone to join"
        else
            m.top.findNode("tgPeople").text = "In the room: " + names
        end if
        items = [["react", "Send a reaction"], ["chat", "Say something"], ["leave", "Leave room"], ["back", "Back"]]
    else
        items = [["create", "Start a room"], ["join", "Join with a code"], ["back", "Back"]]
    end if
    keys = []
    root = CreateObject("roSGNode", "ContentNode")
    for each it in items
        keys.Push(it[0])
        n = root.createChild("ContentNode")
        n.title = it[1]
    end for
    changed = (keys.Count() <> m.tgItems.Count())
    m.tgItems = keys
    if changed or m.tgMenu.content = invalid then m.tgMenu.content = root
    renderChat()
end sub

sub renderChat()
    text = ""
    msgs = m.room.messages
    first = msgs.Count() - 10
    if first < 0 then first = 0
    for i = first to msgs.Count() - 1
        mm = msgs[i]
        if mm <> invalid and mm.text <> invalid
            who = "Someone"
            if mm.name <> invalid then who = mm.name
            if text <> "" then text = text + chr(10)
            text = text + who + ":  " + mm.text
        end if
    end for
    if text = "" then text = "Messages show up here, and over the video while you watch."
    m.top.findNode("tgChat").text = text
end sub

sub onTogetherMenu()
    i = m.tgMenu.itemSelected
    if i < 0 or i >= m.tgItems.Count() then return
    k = m.tgItems[i]
    if k = "back"
        closeTogether()
    else if k = "create"
        act({ action: "create" })
        showToast("Starting a room...")
    else if k = "join"
        askText("Enter the room code", "join", "")
    else if k = "react"
        showBar()
    else if k = "chat"
        askText("Say something", "chat", "")
    else if k = "leave"
        act({ action: "leave" })
    end if
end sub

sub act(body as Object)
    if not needPc() then return
    m.api.base = m.savedPc
    m.api.request = { tag: "act", method: "POST", path: "/together", body: body }
end sub

sub askText(title as String, purpose as String, value as String)
    m.textPurpose = purpose
    d = CreateObject("roSGNode", "StandardKeyboardDialog")
    d.title = title
    d.text = value
    d.buttons = ["Done", "Cancel"]
    d.observeField("buttonSelected", "onAskText")
    m.top.dialog = d
end sub

sub onAskText()
    d = m.top.dialog
    if d = invalid then return
    if d.buttonSelected = 0 and d.text <> ""
        if m.textPurpose = "join"
            act({ action: "join", code: d.text })
            showToast("Joining " + UCase(d.text) + "...")
        else if m.textPurpose = "chat"
            act({ action: "chat", text: d.text })
        end if
    end if
    d.close = true
end sub

' ---------- reactions, chat and the reaction bar ----------

sub buildBar()
    root = CreateObject("roSGNode", "ContentNode")
    for i = 0 to 5
        n = root.createChild("ContentNode")
        n.HDPosterUrl = "pkg:/images/react" + i.ToStr() + ".png"
    end for
    n = root.createChild("ContentNode")
    n.HDPosterUrl = "pkg:/images/ic_chat.png"
    n = root.createChild("ContentNode")
    n.HDPosterUrl = "pkg:/images/ic_cc.png"
    m.barGrid.content = root
end sub

sub showBar()
    m.bar.visible = true
    m.barGrid.setFocus(true)
end sub

sub hideBar()
    if not m.bar.visible then return
    m.bar.visible = false
    if m.video.visible
        m.video.setFocus(true)
    else if m.together.visible
        m.tgMenu.setFocus(true)
    end if
end sub

sub onBarSelected()
    i = m.barGrid.itemSelected
    if i >= 0 and i <= 5
        floatReaction(i)
        act({ action: "react", emoji: m.REACTIONS[i] })
    else if i = 6
        hideBar()
        askText("Say something", "chat", "")
    else if i = 7
        if m.video.globalCaptionMode = "On" then m.video.globalCaptionMode = "Off" else m.video.globalCaptionMode = "On"
        if m.video.globalCaptionMode = "On" then showToast("Captions on") else showToast("Captions off")
    end if
end sub

' A reaction rises up the right side of the screen and fades out.
sub floatReaction(i as Integer)
    if i < 0 or i > 5 then return
    m.floatCount = m.floatCount + 1
    id = "f" + m.floatCount.ToStr()
    x = 1380 + Rnd(360)
    p = CreateObject("roSGNode", "Poster")
    p.id = id
    p.uri = "pkg:/images/react" + i.ToStr() + ".png"
    p.width = 120
    p.height = 120
    p.translation = [x, 900]
    a = CreateObject("roSGNode", "Animation")
    a.id = id + "a"
    a.duration = 2.6
    a.easeFunction = "outQuad"
    mv = a.createChild("Vector2DFieldInterpolator")
    mv.key = [0.0, 1.0]
    mv.keyValue = [[x, 900], [x - 40 + Rnd(80), 360]]
    mv.fieldToInterp = id + ".translation"
    fade = a.createChild("FloatFieldInterpolator")
    fade.key = [0.0, 0.15, 0.7, 1.0]
    fade.keyValue = [0.0, 1.0, 1.0, 0.0]
    fade.fieldToInterp = id + ".opacity"
    m.floats.appendChild(p)
    m.floats.appendChild(a)
    a.observeField("state", "onFloatDone")
    a.control = "start"
end sub

sub onFloatDone(event as Object)
    if event.getData() <> "stopped" then return
    a = event.getRoSGNode()
    ' Remove the finished animation and its picture.
    pic = m.floats.findNode(Left(a.id, Len(a.id) - 1))
    if pic <> invalid then m.floats.removeChild(pic)
    m.floats.removeChild(a)
end sub

sub showBubble(name as String, text as String)
    m.top.findNode("bubbleName").text = name
    m.top.findNode("bubbleText").text = text
    m.bubble.visible = true
    m.bubbleTimer.control = "stop"
    m.bubbleTimer.control = "start"
end sub

sub hideBubble()
    m.bubble.visible = false
end sub

' Commands from Beamline on the computer about the room.
sub onTogetherCommand(c as Object)
    if c.cmd = "together"
        applyRoom(c)
    else if c.cmd = "together-msg"
        who = "Someone"
        if c.name <> invalid then who = c.name
        if c.emoji <> invalid and c.emoji <> ""
            for i = 0 to 5
                if m.REACTIONS[i] = c.emoji then floatReaction(i)
            end for
        else if c.text <> invalid
            if not m.together.visible then showBubble(who, c.text)
            m.room.messages.Push({ name: who, text: c.text })
            if m.together.visible then renderChat()
        end if
    end if
end sub
