import Foundation
import Security
import CryptoKit
import LocalLabCore

enum AccountCredential {
    static var installation: String {
        guard let support=ProcessInfo.processInfo.environment["LOCAL_LAB_DEVELOPMENT_SUPPORT"] else { return "production" }
        let resolved=URL(fileURLWithPath:support,isDirectory:true).standardizedFileURL.resolvingSymlinksInPath().path
        return "development-"+SHA256.hash(data:Data(resolved.utf8)).map { String(format:"%02x",$0) }.joined()
    }
    static func perform(_ action: String, credential: String?) throws -> String {
        let query: [String:Any] = [kSecClass as String:kSecClassGenericPassword,
            kSecAttrService as String:"ai.locallab.account-return", kSecAttrAccount as String:installation+"/"+TrustedNavigation.origin.absoluteString,
            kSecAttrSynchronizable as String:false]
        if action == "read" {
            var read = query
            read[kSecReturnData as String] = true
            read[kSecMatchLimit as String] = kSecMatchLimitOne
            var value: CFTypeRef?
            let status = SecItemCopyMatching(read as CFDictionary, &value)
            if status == errSecItemNotFound { return "" }
            guard status == errSecSuccess, let data = value as? Data, let text = String(data:data,encoding:.utf8) else { throw CocoaError(.fileReadNoPermission) }
            return text
        }
        if action == "clear" {
            let status = SecItemDelete(query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw CocoaError(.fileWriteNoPermission) }
            return ""
        }
        guard action == "store", let credential, credential.count == 64,
              credential.allSatisfy({ "0123456789abcdef".contains($0) }) else {
            throw NSError(domain: "LocalLabAccount", code: 1, userInfo: [NSLocalizedDescriptionKey: "The saved sign-in credential is invalid."])
        }
        let fields: [String:Any] = [kSecValueData as String:Data(credential.utf8)]
        let status = SecItemUpdate(query as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound {
            var insert = query.merging(fields) { _,new in new }
            insert[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            guard SecItemAdd(insert as CFDictionary,nil) == errSecSuccess else { throw CocoaError(.fileWriteNoPermission) }
        } else if status != errSecSuccess { throw CocoaError(.fileWriteNoPermission) }
        return ""
    }
}
