sub init()
    m.top.functionName = "run"
end sub

sub run()
    port = CreateObject("roMessagePort")
    m.top.observeField("key", port)
    m.top.observeField("text", port)
    m.top.observeField("active", port)
    frameNo = 0
    lastState = 0
    clock = CreateObject("roTimespan")
    clock.Mark()
    lastFrame = -1000

    while true
        msg = wait(60, port)
        if type(msg) = "roSGNodeEvent"
            field = msg.getField()
            if field = "key"
                reply = postJson("/key", { key: msg.getData() })
                if reply <> invalid then m.top.reply = reply
                lastFrame = -1000 ' show the result right away
            else if field = "text"
                t = msg.getData()
                if t <> invalid
                    postJson("/text", t)
                    lastFrame = -1000
                end if
            end if
        end if

        if m.top.active and m.top.base <> ""
            now = clock.TotalMilliseconds()
            ' About 6 pictures a second: smooth enough to follow, light on Wi-Fi.
            if now - lastFrame >= 160
                lastFrame = now
                frameNo = (frameNo + 1) mod 2
                path = "tmp:/beamline_frame" + frameNo.ToStr() + ".jpg"
                xfer = CreateObject("roUrlTransfer")
                xfer.SetUrl(m.top.base + "/frame.jpg")
                if xfer.GetToFile(path) = 200
                    m.top.frameUri = path
                end if
            end if
            if now - lastState >= 1000
                lastState = now
                s = getJson("/state")
                if s <> invalid then m.top.state = s
            end if
        end if
    end while
end sub

function getJson(path as String) as Dynamic
    xfer = CreateObject("roUrlTransfer")
    xfer.SetUrl(m.top.base + path)
    body = xfer.GetToString()
    if body = "" then return invalid
    return ParseJson(body)
end function

function postJson(path as String, data as Object) as Dynamic
    xfer = CreateObject("roUrlTransfer")
    xfer.SetUrl(m.top.base + path)
    xfer.AddHeader("Content-Type", "application/json")
    port = CreateObject("roMessagePort")
    xfer.SetMessagePort(port)
    if not xfer.AsyncPostFromString(FormatJson(data)) then return invalid
    msg = wait(4000, port)
    if type(msg) = "roUrlEvent" and msg.GetResponseCode() = 200
        return ParseJson(msg.GetString())
    end if
    xfer.AsyncCancel()
    return invalid
end function
