sub init()
    m.top.functionName = "run"
end sub

sub run()
    info = CreateObject("roAppInfo")
    m.version = info.GetVersion()
    m.isDev = "0"
    if info.IsDev() then m.isDev = "1"
    after = 0
    misses = 0
    while true
        pc = m.top.pc
        if pc = invalid or pc = ""
            pc = findPc()
            if pc <> ""
                m.top.pc = pc
                m.top.found = pc
            else
                sleep(5000)
            end if
        else
            result = poll(pc, after)
            if result = invalid
                misses = misses + 1
                ' The computer moved or Beamline closed: look for it again.
                if misses >= 3
                    m.top.pc = ""
                    misses = 0
                end if
                sleep(3000)
            else
                misses = 0
                if result.commands <> invalid
                    for each c in result.commands
                        if c.qseq <> invalid and c.qseq > after then after = c.qseq
                        c.fromPc = pc
                        m.top.command = c
                    end for
                end if
            end if
        end if
    end while
end sub

' Long poll: the computer answers as soon as there is something to do.
function poll(pc as String, after as Integer) as Dynamic
    xfer = CreateObject("roUrlTransfer")
    port = CreateObject("roMessagePort")
    xfer.SetMessagePort(port)
    xfer.SetUrl(pc + "/next?after=" + after.ToStr() + "&v=" + m.version + "&dev=" + m.isDev)
    if not xfer.AsyncGetToString() then return invalid
    msg = wait(32000, port)
    if type(msg) = "roUrlEvent" and msg.GetResponseCode() = 200
        return ParseJson(msg.GetString())
    end if
    xfer.AsyncCancel()
    return invalid
end function

' Ask the network where Beamline is (SSDP).
function findPc() as String
    port = CreateObject("roMessagePort")
    sock = CreateObject("roDatagramSocket")
    sock.SetMessagePort(port)
    target = CreateObject("roSocketAddress")
    target.SetAddress("239.255.255.250:1900")
    sock.SetSendToAddress(target)
    sock.NotifyReadable(true)
    msg = "M-SEARCH * HTTP/1.1" + chr(13) + chr(10)
    msg = msg + "HOST: 239.255.255.250:1900" + chr(13) + chr(10)
    msg = msg + "MAN: " + chr(34) + "ssdp:discover" + chr(34) + chr(13) + chr(10)
    msg = msg + "ST: urn:beamlineapp:service:pc:1" + chr(13) + chr(10)
    msg = msg + "MX: 1" + chr(13) + chr(10) + chr(13) + chr(10)
    sock.SendStr(msg)
    found = ""
    clock = CreateObject("roTimespan")
    while clock.TotalMilliseconds() < 3000 and found = ""
        ev = wait(500, port)
        if type(ev) = "roSocketEvent" and sock.IsReadable()
            reply = sock.ReceiveStr(4096)
            for each line in reply.Split(chr(10))
                if LCase(Left(line, 9)) = "location:"
                    found = Mid(line, 10).Trim()
                end if
            end for
        else if ev = invalid
            sock.SendStr(msg)
        end if
    end while
    sock.Close()
    return found
end function
