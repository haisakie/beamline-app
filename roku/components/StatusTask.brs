sub init()
    m.top.functionName = "run"
end sub

sub run()
    port = CreateObject("roMessagePort")
    m.top.observeField("report", port)
    caps = deviceCaps()
    capsSentTo = ""

    while true
        msg = wait(0, port)
        if type(msg) = "roSGNodeEvent"
            ' Only send the newest report: drop anything that queued up behind it.
            latest = msg.getData()
            while true
                more = port.getMessage()
                if more = invalid then exit while
                if type(more) = "roSGNodeEvent" then latest = more.getData()
            end while

            url = m.top.callback
            if url <> invalid and url <> "" and latest <> invalid
                ' Tell each new session what this TV can decode, once.
                if capsSentTo <> url
                    latest.caps = caps
                    capsSentTo = url
                end if
                post(url, FormatJson(latest))
            end if
        end if
    end while
end sub

sub post(url as String, body as String)
    xfer = CreateObject("roUrlTransfer")
    xfer.SetUrl(url)
    xfer.AddHeader("Content-Type", "application/json")
    xfer.SetMessagePort(CreateObject("roMessagePort"))
    xfer.EnableEncodings(false)
    ' Short timeout: a missed status report is fine, a stuck thread is not.
    if xfer.AsyncPostFromString(body)
        wait(1500, xfer.GetMessagePort())
        xfer.AsyncCancel()
    end if
end sub

function deviceCaps() as Object
    di = CreateObject("roDeviceInfo")
    mode = di.GetVideoMode()
    maxHeight = 1080
    if Left(mode, 4) = "2160" then maxHeight = 2160
    if Left(mode, 4) = "720p" then maxHeight = 720
    props = di.GetDisplayProperties()
    hdr = false
    if props <> invalid and props.Hdr10 <> invalid and props.Hdr10 = true then hdr = true
    return {
        maxHeight: maxHeight,
        hevc: di.CanDecodeVideo({ Codec: "hevc" }).Result = true,
        vp9: di.CanDecodeVideo({ Codec: "vp9" }).Result = true,
        av1: di.CanDecodeVideo({ Codec: "av1" }).Result = true,
        hdr: hdr,
        model: di.GetModel(),
        videoMode: mode
    }
end function
