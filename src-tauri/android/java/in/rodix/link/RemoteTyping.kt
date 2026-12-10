package `in`.rodix.link

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.media.AudioManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityNodeInfo
import uniffi.app_lib.Key

/**
 * Typing from another device into this phone: text into the focused field and keys as accessibility actions,
 * offered first to Link's own page when it is in front. Used for remote input and the remote control
 * viewer's keyboard (both through LinkControls).
 */
object RemoteTyping {
    private val main = Handler(Looper.getMainLooper())

    /** A key by the name another device sends ("ENTER", "BACK", ...), as the core names it. */
    @JvmStatic
    fun offerKey(context: Context, name: String) {
        uniffi.app_lib.keyForName(name)?.let { offer(context, null, it) }
    }

    /** Text and keys go to Link's own page first when it has the focus, otherwise to the focused field. */
    @JvmStatic
    fun offer(context: Context, text: String?, key: Key?) {
        val app = context.applicationContext
        val name = key?.name
        val offered = MainActivity.offerRemoteInputToPage(text, name) { handled -> if (!handled) main.post { apply(app, text, key) } }
        if (!offered) main.post { apply(app, text, key) }
    }

    private fun apply(app: Context, text: String?, key: Key?) {
        val service = LinkAccessibilityService.getInstance() ?: return warnNoService(app)
        try {
            if (!text.isNullOrEmpty()) insertText(service, text)
            if (key != null) press(app, service, key)
        } catch (e: Exception) {
            android.util.Log.e("RemoteTyping", "Could not apply remote input", e)
        }
    }

    // Raw key events need INJECT_EVENTS, which only the system holds: keys become accessibility actions, and
    // volume goes through the audio service.
    private fun press(app: Context, service: LinkAccessibilityService, key: Key) {
        when (key) {
            Key.BACK, Key.ESCAPE, Key.FULLSCREEN -> service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
            Key.HOME -> service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME)
            Key.RECENTS -> service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_RECENTS)
            Key.LOCK -> service.lockScreen()
            Key.UP, Key.PAGE_UP, Key.MEDIA_PREV -> service.moveFocus(LinkAccessibilityService.DIRECTION_UP)
            Key.DOWN, Key.PAGE_DOWN, Key.MEDIA_NEXT, Key.TAB -> service.moveFocus(LinkAccessibilityService.DIRECTION_DOWN)
            Key.LEFT -> service.moveFocus(LinkAccessibilityService.DIRECTION_LEFT)
            Key.RIGHT -> service.moveFocus(LinkAccessibilityService.DIRECTION_RIGHT)
            Key.ENTER -> service.clickFocused()
            Key.MENU -> service.performMenu()
            Key.PLAY_PAUSE -> service.performPlayPause()
            Key.BACKSPACE, Key.DELETE -> service.deleteBeforeFocused()
            Key.SELECT_ALL -> service.selectAllFocused()
            Key.COPY -> service.copyFocused()
            Key.PASTE -> service.pasteFocused()
            Key.CUT -> service.cutFocused()
            Key.VOLUME_UP -> volume(app, AudioManager.ADJUST_RAISE)
            Key.VOLUME_DOWN -> volume(app, AudioManager.ADJUST_LOWER)
            Key.START_SHOW, Key.MEDIA_STOP -> {}
        }
    }

    private fun volume(app: Context, direction: Int) {
        app.getSystemService(AudioManager::class.java)?.adjustStreamVolume(AudioManager.STREAM_MUSIC, direction, AudioManager.FLAG_SHOW_UI)
    }

    // Needs a focused editable field: the text is spliced in at the selection.
    private fun insertText(service: LinkAccessibilityService, text: String) {
        val focused = service.rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return
        // The node comes from the accessibility cache, which catches up with the last edit only when the app's
        // text-changed event arrives; fast typing read stale text and wrote it back garbled. refresh reads it now.
        focused.refresh()
        val hint = focused.hintText?.toString()
        val existing = focused.text?.toString()?.takeUnless { focused.isShowingHintText || it == hint } ?: ""
        val (start, end) = focused.textSelectionStart to focused.textSelectionEnd
        val (updated, cursor) = if (start in 0..existing.length && end in start..existing.length) {
            existing.substring(0, start) + text + existing.substring(end) to start + text.length
        } else {
            existing + text to existing.length + text.length
        }
        val args = Bundle()
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, updated)
        focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        args.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, cursor)
        args.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, cursor)
        focused.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, args)
    }

    private var lastWarnedAt = 0L

    private fun warnNoService(app: Context) {
        val now = android.os.SystemClock.uptimeMillis()
        if (now - lastWarnedAt < 10_000) return
        lastWarnedAt = now
        android.widget.Toast.makeText(app, "Turn on Link in Settings › Accessibility to receive remote input", android.widget.Toast.LENGTH_LONG).show()
    }
}
