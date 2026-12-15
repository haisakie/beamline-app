package app.beamline.android.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import app.beamline.android.R

/** Beamline's palette (same as the PC app): lavender on a violet night. */
object C {
    val night = Color(0xFF15121F)
    val dusk = Color(0xFF1E1A2B)
    val raised = Color(0xFF2A2440)
    val line = Color(0xFF362F4D)
    val text = Color(0xFFEEEAF6)
    val muted = Color(0xFFA39CB8)
    val faint = Color(0xFF6F6887)
    val lavender = Color(0xFFB07CE8)
    val lavenderHi = Color(0xFFC9A3F2)
    val ink = Color(0xFF1B1030)
    val safe = Color(0xFF6FD3A0)
    val keep = Color(0xFFF0B25A)
    val warp = Color(0xFFF6821F)
    val bad = Color(0xFFFF7A7A)
}

val DmSans = FontFamily(
    Font(R.font.dm_sans_regular, FontWeight.Normal),
    Font(R.font.dm_sans_medium, FontWeight.Medium),
    Font(R.font.dm_sans_bold, FontWeight.Bold),
)

private fun style(size: Int, weight: FontWeight, line: Int = size + 6) =
    TextStyle(fontFamily = DmSans, fontWeight = weight, fontSize = size.sp, lineHeight = line.sp)

@Composable
fun BeamlineTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = C.lavender, onPrimary = C.ink,
            background = C.night, onBackground = C.text,
            surface = C.dusk, onSurface = C.text, onSurfaceVariant = C.muted,
            surfaceVariant = C.raised, outline = C.line,
            surfaceContainerLow = C.dusk, surfaceContainer = C.dusk, surfaceContainerHigh = C.raised,
            error = C.bad,
        ),
        typography = Typography(
            headlineMedium = style(28, FontWeight.Bold, 34),
            titleLarge = style(20, FontWeight.Bold),
            titleMedium = style(16, FontWeight.Medium),
            bodyLarge = style(16, FontWeight.Normal),
            bodyMedium = style(14, FontWeight.Normal, 20),
            bodySmall = style(12, FontWeight.Normal, 16),
            labelLarge = style(14, FontWeight.Medium),
            labelMedium = style(12, FontWeight.Medium),
            labelSmall = style(11, FontWeight.Medium),
        ),
        content = content,
    )
}
