sub init()
    m.ring = m.top.findNode("ring")
    m.bg = m.top.findNode("bg")
end sub

sub onContent()
    c = m.top.itemContent
    if c = invalid then return
    recent = (c.kind = "recent")
    for each id in ["icon", "title", "sub"]
        m.top.findNode(id).visible = not recent
    end for
    for each id in ["thumb", "track", "fill", "rTitle", "rSub"]
        m.top.findNode(id).visible = recent
    end for
    if recent
        m.bg.uri = "pkg:/images/tile_tall.png"
        m.ring.uri = "pkg:/images/tile_tall_focus.png"
        m.top.findNode("thumb").uri = c.HDPosterUrl
        m.top.findNode("rTitle").text = c.title
        m.top.findNode("rSub").text = c.shortDescriptionLine1
        p = c.progress
        if p = invalid then p = 0
        m.top.findNode("track").visible = (p > 0)
        m.top.findNode("fill").width = Int(372 * p)
    else
        m.bg.uri = "pkg:/images/tile.png"
        m.ring.uri = "pkg:/images/tile_focus.png"
        m.top.findNode("icon").uri = c.HDPosterUrl
        m.top.findNode("title").text = c.title
        m.top.findNode("sub").text = c.shortDescriptionLine1
    end if
end sub

sub onFocus()
    m.ring.opacity = m.top.focusPercent
end sub
