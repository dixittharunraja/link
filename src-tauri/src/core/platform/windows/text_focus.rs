// While a remote control session runs, tells whether a text field has keyboard focus on this PC, so the
// viewing phone can raise its keyboard and lower it again. Windows' UI Automation reports focus changes in
// any app; one that does not describe its controls (many games) is never seen as a text field.

use std::sync::Mutex;

use tokio::sync::mpsc;
use windows::core::{implement, Ref, Result};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationCacheRequest, IUIAutomationElement, IUIAutomationFocusChangedEventHandler,
    IUIAutomationFocusChangedEventHandler_Impl, UIA_DocumentControlTypeId, UIA_EditControlTypeId, UIA_ValueIsReadOnlyPropertyId,
};

use crate::core::platform::TextFocus;

/// Starts watching; `None` when UI Automation is unavailable. Stops when the returned value is dropped.
pub fn watch() -> Option<TextFocus> {
    let (tx, changes) = mpsc::unbounded_channel();
    let (stop, stopped) = std::sync::mpsc::channel::<()>();
    let (ready_tx, ready_rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        // SAFETY: COM for this thread only, undone below after every COM object here is released.
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        match register(tx) {
            Ok((automation, handler)) => {
                let _ = ready_tx.send(true);
                // Events arrive on UI Automation's own threads; this one only waits for the session to end.
                let _ = stopped.recv();
                // SAFETY: removes the handler added in `register`, on a live automation object.
                unsafe {
                    let _ = automation.RemoveFocusChangedEventHandler(&handler);
                }
            }
            Err(e) => {
                log::warn!("Text focus is not watched: {}", e);
                let _ = ready_tx.send(false);
            }
        }
        // SAFETY: pairs with CoInitializeEx above.
        unsafe { CoUninitialize() };
    });
    ready_rx.recv().ok()?.then_some(TextFocus { changes, _stop: stop })
}

fn register(tx: mpsc::UnboundedSender<bool>) -> Result<(IUIAutomation, IUIAutomationFocusChangedEventHandler)> {
    // SAFETY: plain COM creation and registration on this thread's apartment.
    unsafe {
        let automation: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
        let handler: IUIAutomationFocusChangedEventHandler = FocusHandler { tx, last: Mutex::new(None) }.into();
        automation.AddFocusChangedEventHandler(None::<&IUIAutomationCacheRequest>, &handler)?;
        Ok((automation, handler))
    }
}

#[implement(IUIAutomationFocusChangedEventHandler)]
struct FocusHandler {
    tx: mpsc::UnboundedSender<bool>,
    // Only changes are sent: focus moving between two text fields says nothing new.
    last: Mutex<Option<bool>>,
}

impl IUIAutomationFocusChangedEventHandler_Impl for FocusHandler_Impl {
    fn HandleFocusChangedEvent(&self, sender: Ref<'_, IUIAutomationElement>) -> Result<()> {
        let typing = sender.as_ref().is_some_and(|element| {
            // SAFETY: reading two properties of the element UI Automation handed us.
            unsafe {
                let kind = element.CurrentControlType().map(|k| k.0).unwrap_or(0);
                let read_only = element.GetCurrentPropertyValue(UIA_ValueIsReadOnlyPropertyId).ok().and_then(|v| bool::try_from(&v).ok());
                takes_text(kind, read_only)
            }
        });
        let mut last = self.last.lock().unwrap_or_else(|e| e.into_inner());
        if *last != Some(typing) {
            *last = Some(typing);
            let _ = self.tx.send(typing);
        }
        Ok(())
    }
}

/// Whether a focused control of UI Automation type `kind` takes typing. An edit box does unless it says it is
/// read-only; a document (a web page, a word processor's page) only when it says it is not, since a page
/// being read is a document too.
pub(crate) fn takes_text(kind: i32, read_only: Option<bool>) -> bool {
    if kind == UIA_EditControlTypeId.0 {
        read_only != Some(true)
    } else if kind == UIA_DocumentControlTypeId.0 {
        read_only == Some(false)
    } else {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::takes_text;

    const EDIT: i32 = 50004;
    const DOCUMENT: i32 = 50030;
    const BUTTON: i32 = 50000;

    #[test]
    fn edit_boxes_take_text_unless_read_only() {
        assert!(takes_text(EDIT, None));
        assert!(takes_text(EDIT, Some(false)));
        assert!(!takes_text(EDIT, Some(true)));
    }

    #[test]
    fn documents_take_text_only_when_they_say_so() {
        assert!(takes_text(DOCUMENT, Some(false)));
        assert!(!takes_text(DOCUMENT, None));
        assert!(!takes_text(DOCUMENT, Some(true)));
        assert!(!takes_text(BUTTON, Some(false)));
    }

    #[test]
    #[ignore = "needs a desktop session"]
    fn watching_starts_and_stops() {
        let watch = super::watch().expect("UI Automation is available");
        drop(watch);
    }
}
