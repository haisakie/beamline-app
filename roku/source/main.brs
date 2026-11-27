' Beamline Roku channel entry point.
' Launch params (from the PC app via ECP /launch/dev?...):
'   url   - stream address (direct or through the PC relay)
'   fmt   - hls | dash | mp4 | mkv
'   title - shown in the player
'   cb    - where to POST playback status (the PC relay)
'   sid   - playback session id
'   pos   - start position in seconds
' While running, the PC sends commands through ECP /input?cmd=...

sub Main(args as Dynamic)
    screen = CreateObject("roSGScreen")
    port = CreateObject("roMessagePort")
    screen.setMessagePort(port)
    scene = screen.CreateScene("MainScene")
    screen.show()

    ' Commands sent while the channel is open arrive as roInputEvents
    ' (also how Roku delivers deep links to a running app).
    input = CreateObject("roInput")
    input.setMessagePort(port)

    ' Watch memory, so the app can free things up before Roku has to close it.
    memory = CreateObject("roAppMemoryMonitor")
    if memory <> invalid
        memory.setMessagePort(port)
        memory.EnableMemoryWarningEvent(true)
        memory.EnableLowGeneralMemoryEvent(true)
        print "Beamline memory: limit "; memory.GetChannelMemoryLimit(); " available "; memory.GetChannelAvailableMemory(); " used% "; memory.GetMemoryLimitPercent()
    end if

    seq = 0
    hasVideo = args <> invalid and args.url <> invalid and args.url <> ""
    hasDeepLink = args <> invalid and args.contentId <> invalid and args.mediaType <> invalid
    hasBrowse = args <> invalid and args.mode <> invalid and args.pc <> invalid
    if hasVideo or hasDeepLink or hasBrowse
        seq = seq + 1
        scene.command = makeCommand(args, "load", seq)
    end if

    while true
        msg = wait(0, port)
        msgType = type(msg)
        if msgType = "roSGScreenEvent"
            if msg.isScreenClosed() then return
        else if msgType = "roInputEvent"
            if msg.isInput()
                info = msg.getInfo()
                cmdName = "load"
                if info.cmd <> invalid then cmdName = info.cmd
                ' A deep link (contentId + mediaType) while the app is open.
                if info.contentId <> invalid and info.mediaType <> invalid and info.cmd = invalid then cmdName = "load"
                seq = seq + 1
                scene.command = makeCommand(info, cmdName, seq)
            end if
        else if msgType = "roAppMemoryMonitorEvent"
            print "Beamline memory warning: "; memory.GetMemoryLimitPercent(); "% used"
        end if
    end while
end sub

function makeCommand(source as Object, cmdName as String, seq as Integer) as Object
    c = {}
    for each key in source
        c[key] = source[key]
    end for
    c.cmd = LCase(cmdName)
    c.seq = seq ' makes every command a new value, so the scene always sees it
    return c
end function
