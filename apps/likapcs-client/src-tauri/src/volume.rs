//! Windows system volume: the default multimedia playback endpoint, not the WebView volume.

#[cfg(windows)]
pub fn set_volume(level: u8) -> Result<(), String> {
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};

    // A blocking worker owns its COM apartment. Keep the COM objects inside the closure so they
    // are dropped before CoUninitialize, including on an error path.
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok().map_err(|e| e.to_string())?;
        let result = (|| {
            let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let device = enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia)?;
            let endpoint: IAudioEndpointVolume = device.Activate(CLSCTX_ALL, None)?;
            endpoint.SetMasterVolumeLevelScalar(level as f32 / 100.0, std::ptr::null())?;
            // A nonzero slider level must be audible even if Windows was previously muted.
            endpoint.SetMute(level == 0, std::ptr::null())?;
            windows::core::Result::Ok(())
        })();
        CoUninitialize();
        result.map_err(|e| e.to_string())
    }
}

#[cfg(not(windows))]
pub fn set_volume(_level: u8) -> Result<(), String> {
    Err("System volume is supported only on Windows".into())
}
