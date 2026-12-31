//! The Windows side of `crate::update`: the request to GitHub and the notice.

use windows::core::{h, HSTRING};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::Uri;
use windows::Web::Http::HttpClient;
use windows::UI::Notifications::{
    NotificationSetting, ToastNotification, ToastNotificationManager,
};

use crate::tray::local;
use crate::update::{page, LATEST};

pub fn ask_github() -> windows::core::Result<String> {
    super::ensure_runtime();
    let client = HttpClient::new()?;
    let headers = client.DefaultRequestHeaders()?;
    // GitHub refuses requests without a user agent.
    let agent = concat!("ii-tools/", env!("II_VERSION"));
    headers.TryAppendWithoutValidation(h!("User-Agent"), &HSTRING::from(agent))?;
    headers.TryAppendWithoutValidation(h!("Accept"), h!("application/vnd.github+json"))?;
    let answer = client.GetStringAsync(&Uri::CreateUri(&HSTRING::from(LATEST))?)?;
    Ok(answer.get()?.to_string())
}

/// Shows the notice, and says whether Windows took it: not while notifications are off.
/// `version` comes from `Updates`, which only lets numbers through.
pub fn notify(version: &str) -> windows::core::Result<bool> {
    super::ensure_runtime();
    let title = local("is available", "está disponível");
    let text = local(
        "Click to open the download page.",
        "Clique para abrir a página de download.",
    );
    let xml = format!(
        r#"<toast activationType="protocol" launch="{}"><visual><binding template="ToastGeneric"><text>ii tools {version} {title}</text><text>{text}</text></binding></visual></toast>"#,
        page(version)
    );
    let doc = XmlDocument::new()?;
    doc.LoadXml(&HSTRING::from(xml))?;
    let toast = ToastNotification::CreateToastNotification(&doc)?;
    toast.SetTag(h!("update"))?;
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(h!("dev.ii.tools.windows"))?;
    notifier.Show(&toast)?;
    // Windows has no setting to tell for an app that never showed a notification before.
    Ok(notifier
        .Setting()
        .map_or(true, |s| s == NotificationSetting::Enabled))
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "asks GitHub"]
    fn github_answers_with_the_latest_release() {
        let answer = super::ask_github().unwrap();
        let release: serde_json::Value = serde_json::from_str(&answer).unwrap();
        assert!(release["tag_name"].as_str().unwrap().starts_with('v'));
        assert!(release["assets"].is_array());
    }
}
