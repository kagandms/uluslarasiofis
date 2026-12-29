' Runs the OCR link without a window and starts it again if it stops. Exit code 0 means another copy already runs.
' Ends at once while the reader-off marker exists (the staff screen's Kapat; Baslat removes it).
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
folder = files.GetParentFolderName(WScript.ScriptFullName)
stateFolder = shell.ExpandEnvironmentStrings("%USERPROFILE%") & "\.uluslarasiofis-scanner"
python = stateFolder & "\ocr-venv\Scripts\pythonw.exe"
shell.CurrentDirectory = folder
Do Until files.FileExists(stateFolder & "\reader-off")
    If shell.Run(Chr(34) & python & Chr(34) & " " & Chr(34) & folder & "\ocr_link.py" & Chr(34), 0, True) = 0 Then Exit Do
    WScript.Sleep 10000
Loop
